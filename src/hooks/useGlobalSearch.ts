import { useSourceHealthStore } from '@/store/sourceHealthStore';
import { sourceMessage } from '@/lib/onlineReliability';
import { useState, useRef, useCallback } from 'react';
import { launchCacheGet, launchCacheSet } from '@/lib/launchCache';
import { fetchLibgenBooks } from '@/online-books/libgen/api';
import { fetchGutenbergBooks } from '@/online-books/gutenberg/api';
import { fetchAnnasArchiveBooks } from '@/online-books/annas-archive/api';
import type { OnlineAdvancedFilters } from '@/store/onlineSearchStore';
import { useSourceStore } from '@/store/sourceStore';
import { pluginApi } from '@/lib/pluginSources';
import { getErrorMessage, parseError } from '@/lib/errors';

export type BookSourceFilter = 'all' | 'libgen' | 'gutenberg' | 'annas-archive' | 'royalroad' | 'scribblehub';

export interface UnifiedSearchResult {
  id: string; // The URL to download
  source: 'libgen' | 'gutenberg' | 'annas-archive' | 'royalroad' | 'scribblehub';
  title: string;
  author: string;
  coverUrl?: string;
  format?: string;
  year?: number;
  language?: string;
  downloadUrl: string;
  mirrors?: string[];
  size?: string;
  publisher?: string;
  extra?: Record<string, any>;
  sourceContentId?: string;
  downloadMode?: 'serialEpub';
}

export interface SourceSearchWarning {
  sourceId: 'royalroad' | 'scribblehub';
  message: string;
  verificationUrl: string;
}

export function useGlobalSearch() {
  const [results, setResults] = useState<UnifiedSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [sourceWarnings, setSourceWarnings] = useState<SourceSearchWarning[]>([]);

  // Slice 7 guards: a generation counter discards stale in-flight responses
  // when the query changes, and an AbortController cancels the wire-level
  // fetch (gutenberg). Results are capped so the DOM stays light.
  const requestGenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const RESULTS_CAP = 150;

  const search = useCallback(async (query: string, page: number = 1, filters?: OnlineAdvancedFilters, source: BookSourceFilter = 'all') => {
    setLoading(true);
    setError(null);
    const gen = ++requestGenRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

      const isStale = () => gen !== requestGenRef.current;
      const discoveryQuery = query || (source === 'royalroad' || source === 'scribblehub' ? 'fantasy' : source === 'libgen' || source === 'annas-archive' ? 'fiction' : '');
      const cacheKey = `books:${discoveryQuery}:${source}:${JSON.stringify(filters ?? {})}`;
    // Overall search bound: no matter what any fetcher does (hung DNS,
    // blackholed endpoint, dead invoke), the spinner must not spin forever.
    // On timeout we cancel wire fetches, discard late results, and surface
    // an error instead of an infinite loading state.
    const overallTimer = setTimeout(() => {
      if (isStale()) return;
      controller.abort();
      requestGenRef.current++; // drop any late-resolving fetcher results
      setError('Search timed out. Check your connection and try again.');
      setLoading(false);
      setHasMore(false);
    }, 18_000);
    const apply = (updater: (prev: UnifiedSearchResult[]) => UnifiedSearchResult[]) => {
      if (isStale()) return;
      setResults(prev => {
        const combined = updater(prev).slice(0, RESULTS_CAP);
        if (!isStale() && page === 1 && discoveryQuery) {
          launchCacheSet(cacheKey, combined);
        }
        return combined;
      });
    };

    try {
      let libgenQuery = discoveryQuery;
      if (!libgenQuery && filters) {
        if (filters.title) libgenQuery = filters.title;
        else if (filters.author) libgenQuery = filters.author;
        else if (filters.series) libgenQuery = filters.series;
      }

      const isEnabled = (sourceId: string) => {
        const s = useSourceStore.getState().sources.find((src) => src.id === sourceId);
        return s ? Boolean(s.enabled && s.implemented) : false;
      };

    if (page === 1) {
      setResults([]);
      setSourceWarnings([]);
      // Slice 10 (instant launch): paint last session's results instantly
      // when reopening the books section with the same query.
        const cached = launchCacheGet<UnifiedSearchResult[]>(cacheKey);
        if (cached && cached.length > 0) {
          setResults(cached.filter(book => isEnabled(book.source) && (source === 'all' || book.source === source)));
        setHasMore(false);
      }
    }

      const applyFiltersAndSort = (unified: UnifiedSearchResult[]) => {
        let filtered = unified;
        if (filters) {
          if (filters.title) filtered = filtered.filter(b => b.title.toLowerCase().includes(filters.title!.toLowerCase()));
          if (filters.series) filtered = filtered.filter(b => b.title.toLowerCase().includes(filters.series!.toLowerCase()));
          if (filters.author) filtered = filtered.filter(b => b.author?.toLowerCase().includes(filters.author!.toLowerCase()));
          if (filters.publisher) filtered = filtered.filter(b => b.publisher?.toLowerCase().includes(filters.publisher!.toLowerCase()));
          if (filters.format && filters.format !== 'any') filtered = filtered.filter(b => b.format?.toLowerCase() === filters.format);
          if (filters.language) filtered = filtered.filter(b => b.language?.toLowerCase().includes(filters.language!.toLowerCase()));
          if (filters.yearStart) filtered = filtered.filter(b => b.year && b.year >= filters.yearStart!);
          if (filters.yearEnd) filtered = filtered.filter(b => b.year && b.year <= filters.yearEnd!);
        }
        
        filtered.sort((a, b) => {
          if (a.format === 'epub' && b.format !== 'epub') return -1;
          if (a.format !== 'epub' && b.format === 'epub') return 1;
          return 0;
        });
        
        return filtered;
      };

      let anyHasMore = false;
      let failed = 0;
      const health = useSourceHealthStore.getState();

      const fetchGutenberg = async () => {
        try {
          const gutenbergRes = await fetchGutenbergBooks(discoveryQuery, page, filters, controller.signal);
          if (isStale()) return;
          health.recordSuccess('gutenberg');
          if (gutenbergRes.results) {
            const unified: UnifiedSearchResult[] = [];
            gutenbergRes.results.forEach((book) => {
              const epubFormat = book.formats['application/epub+zip'];
              const downloadUrl = epubFormat;
              if (!downloadUrl) return;
              unified.push({
                id: downloadUrl,
                source: 'gutenberg',
                title: book.title,
                author: book.authors.map(a => a.name).join(', '),
                coverUrl: book.formats['image/jpeg'],
                format: 'epub',
                language: book.languages[0],

                downloadUrl: downloadUrl,
              });
            });
            const filtered = applyFiltersAndSort(unified);
            if (gutenbergRes.next) anyHasMore = true;
            apply(prev => {
              const existingIds = new Set(prev.map(p => p.id));
              const newItems = filtered.filter(f => !existingIds.has(f.id));
              const combined = [...prev, ...newItems];
              return applyFiltersAndSort(combined);
            });
          }
        } catch (e) {
          if (isStale()) return;
          failed++;
          health.recordFailure('gutenberg', 'error');
          console.error("Gutenberg search error:", e);
          if (!isStale() && source === 'gutenberg') {
            setError(sourceMessage(e));
          }
        }
      };

      const fetchLibgen = async () => {
        try {
          const libgenRes = await fetchLibgenBooks(libgenQuery, page, 50);
          if (isStale()) return;
          health.recordSuccess('libgen');
          if (libgenRes.items) {
            const unified: UnifiedSearchResult[] = [];
            libgenRes.items.forEach((book: any) => {
              unified.push({
                id: book.extra?.url || book.id,
                source: 'libgen',
                title: book.title,
                author: book.extra?.author || 'Unknown',
                coverUrl: book.coverUrl || book.cover_url,
                format: (book.extra?.format || '').toLowerCase(),
                year: book.extra?.year ? parseInt(book.extra.year) : undefined,
                language: book.extra?.language,
                size: book.extra?.file_size,
                downloadUrl: book.extra?.url || book.id,
                sourceContentId: book.id,
                mirrors: [
                  book.extra?.url,
                  book.extra?.mirror_1,
                  book.extra?.mirror_2,
                  book.extra?.mirror_3,
                  book.extra?.mirror_4,
                ].filter(Boolean) as string[],
                extra: book.extra,
              });
            });
            const filtered = applyFiltersAndSort(unified);
            if (filtered.length > 0) anyHasMore = true;
            apply(prev => {
              const existingIds = new Set(prev.map(p => p.id));
              const newItems = filtered.filter(f => !existingIds.has(f.id));
              const combined = [...prev, ...newItems];
              return applyFiltersAndSort(combined);
            });
          }
        } catch (e) {
          if (isStale()) return;
          failed++;
          health.recordFailure('libgen', 'error');
          console.error("Libgen search error:", e);
          if (!isStale() && source === 'libgen') {
            setError(sourceMessage(e));
          }
        }
      };

      const fetchAnnasArchive = async () => {
        try {
          const annasRes = await fetchAnnasArchiveBooks(libgenQuery, page, 50);
          if (isStale()) return;
          health.recordSuccess('annas-archive');
          if (annasRes.items) {
            const unified: UnifiedSearchResult[] = [];
            annasRes.items.forEach((book: any) => {
              const rawCoverUrl = book.coverUrl || book.cover_url;
              unified.push({
                id: book.extra?.md5 || book.id,
                source: 'annas-archive' as const,
                title: book.title,
                author: book.extra?.author || 'Unknown',
                coverUrl: rawCoverUrl || undefined,
                format: (book.extra?.format || '').toLowerCase(),
                year: book.extra?.year ? parseInt(String(book.extra.year), 10) : undefined,
                language: book.extra?.language,
                size: book.extra?.file_size,
                downloadUrl: book.extra?.detail_url || '',
                mirrors: [book.extra?.detail_url].filter(Boolean) as string[],
                extra: book.extra,
              });
            });
            const filtered = applyFiltersAndSort(unified);
            if (filtered.length > 0) anyHasMore = true;
            apply(prev => {
              const existingIds = new Set(prev.map(p => p.id));
              const newItems = filtered.filter(f => !existingIds.has(f.id));
              const combined = [...prev, ...newItems];
              return applyFiltersAndSort(combined);
            });
          }
        } catch (e) {
          if (isStale()) return;
          failed++;
          health.recordFailure('annas-archive', 'error');
          console.error("Annas Archive search error:", e);
          if (!isStale() && source === 'annas-archive') {
            setError(sourceMessage(e));
          }
        }
      };

      const fetchSerialSource = async (sourceId: 'royalroad' | 'scribblehub') => {
        try {
          const response = await pluginApi.searchWithMeta(sourceId, discoveryQuery, page, 50);
          if (isStale()) return;
          health.recordSuccess(sourceId);
          const unified: UnifiedSearchResult[] = response.items.map((item) => ({
            id: item.id,
            source: sourceId,
            title: item.title,
            author: item.author || String(item.extra?.author || 'Unknown'),
            coverUrl: item.coverUrl || item.cover_url,
            downloadUrl: item.id,
            sourceContentId: item.id,
            downloadMode: item.extra?.downloadMode === 'serialEpub' ? 'serialEpub' : undefined,
            extra: item.extra,
          }));
          if (response.total != null ? (response.offset ?? (page - 1) * 50) + unified.length < response.total : unified.length >= (response.limit || 50)) anyHasMore = true;
          apply((previous) => {
            const seen = new Set(previous.map((item) => `${item.source}:${item.id}`));
            return [...previous, ...unified.filter((item) => !seen.has(`${item.source}:${item.id}`))];
          });
        } catch (error) {
          if (isStale()) return;
          failed++;
          health.recordFailure(sourceId, 'error');
          console.error(`${sourceId} search error:`, error);
          const parsed = parseError(error);
          const message = parsed.userMessage || getErrorMessage(error);
          const isCfChallenge =
            (error && typeof error === 'object' && 'sourceKind' in error &&
              (error as { sourceKind?: unknown }).sourceKind === 'cloudflareChallenge') ||
            /403|cloudflare|challenge|verification|forbidden/i.test(`${message} ${parsed.message} ${parsed.technicalDetails}`);
          if (!isStale() && isCfChallenge) {
            const cfg = useSourceStore.getState().sources.find((item) => item.id === sourceId);
            const verificationUrl = cfg?.website || (sourceId === 'royalroad' ? 'https://www.royalroad.com' : 'https://www.scribblehub.com');
            setSourceWarnings((current) => [...current.filter((warning) => warning.sourceId !== sourceId), {
              sourceId,
              message: `Verification is required to search ${sourceId === 'royalroad' ? 'Royal Road' : 'Scribble Hub'}: ${/https?:\/\//i.test(message) ? 'Browser verification required.' : message}`,
              verificationUrl,
            }]);
          } else if (!isStale() && source === sourceId) {
            setError(sourceMessage(message));
          }
        }
      };

      const fetchers: Promise<void>[] = [];
      if ((source === 'all' && isEnabled('gutenberg')) || (source === 'gutenberg' && isEnabled('gutenberg'))) {
        fetchers.push(fetchGutenberg());
      }
      if ((source === 'all' && isEnabled('libgen')) || (source === 'libgen' && isEnabled('libgen'))) {
        fetchers.push(fetchLibgen());
      }
      if ((source === 'all' && isEnabled('annas-archive')) || (source === 'annas-archive' && isEnabled('annas-archive'))) {
        fetchers.push(fetchAnnasArchive());
      }
      for (const sourceId of ['royalroad', 'scribblehub'] as const) {
        if ((source === 'all' || source === sourceId) && isEnabled(sourceId)) {
          fetchers.push(fetchSerialSource(sourceId));
        }
      }
      await Promise.allSettled(fetchers);
      if (!isStale()) {
        if (source === 'all' && failed && failed === fetchers.length) {
          setError('No sources responded. Check your connection or verify access in Sources.');
        }
        setHasMore(anyHasMore);
      }
  } catch (err: unknown) {
    if (isStale() || (err as Error)?.name === 'AbortError') return;
      setError(sourceMessage(err));
    } finally {
      clearTimeout(overallTimer);
      if (!isStale()) {
        setLoading(false);
      }
    }
  }, []);

  const clear = useCallback(() => {
    requestGenRef.current++;
    abortRef.current?.abort();
    setResults([]);
    setLoading(false);
    setError(null);
    setSourceWarnings([]);
    setHasMore(false);
  }, []);

  return { results, loading, error, hasMore: hasMore && results.length < RESULTS_CAP, sourceWarnings, search, clear };
}
