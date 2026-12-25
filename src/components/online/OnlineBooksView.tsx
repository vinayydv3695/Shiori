import { SourceStatus } from './SourceStatus';
import { sourceMessage } from '@/lib/onlineReliability';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { cn } from '@/lib/utils';
import { useOnlineSearchStore } from '@/store/onlineSearchStore';
import { useSourceStore } from '@/store/sourceStore';
import { useGlobalSearch, type BookSourceFilter, type UnifiedSearchResult } from '@/hooks/useGlobalSearch';
import { OnlineSearchHeader } from './OnlineSearchHeader';
import { Compass } from 'lucide-react';
import { OnlineBooksDashboard } from './OnlineBooksDashboard';
import { ModernBookCard } from './ModernBookCard';
import { SkeletonGrid } from './SkeletonLoaders';
import { OnlineBookSidePanel, type PreviewBook } from './OnlineBookSidePanel';
import { useInView } from 'react-intersection-observer';
import { downloadAndImportGutenberg } from '@/online-books/gutenberg/importer';
import { downloadAndImportAnnas } from '@/online-books/annas-archive/importer';
import { useLibraryStore } from '@/store/libraryStore';
import { openImportedBook } from './downloadActions';
import { useToast, useToastStore } from '@/store/toastStore';
import { useOnlineDownloadStore } from '@/store/onlineDownloadStore';
import { DownloadsButton } from './DownloadQueuePanel';
import { invoke } from '@tauri-apps/api/core';
import { api } from '@/lib/tauri';
import { getErrorMessage } from '@/lib/errors';
import { solveCfChallenge } from '@/cloudflare';
import { AdvancedOnlineSearchDialog } from './AdvancedOnlineSearchDialog';
import { Globe, BookOpen, Library, Zap, Search, Filter, X, type LucideIcon } from 'lucide-react';

const SOURCE_ICONS: Record<string, LucideIcon> = {
  all: Globe,
  gutenberg: BookOpen,
  libgen: Library,
  'annas-archive': Zap,
  royalroad: BookOpen,
  scribblehub: BookOpen,
};

const SOURCE_FILTER_LABELS: Record<string, string> = {
  libgen: 'LibGen',
  gutenberg: 'Gutenberg',
  'annas-archive': "Anna's Archive",
  royalroad: 'Royal Road',
  scribblehub: 'Scribble Hub',
};

export function OnlineBooksView() {
  const searchTimeout = useRef<number | undefined>(undefined);
  const isMobile = useIsMobile();
  const searchQuery = useOnlineSearchStore((state) => state.queries['online-books']);
  const filters = useOnlineSearchStore((state) => state.filters['online-books']);
  const { results, search, clear, loading, error, hasMore, sourceWarnings } = useGlobalSearch();
  const enabledBookSources = useSourceStore((state) => state.sources).filter(
    (s) => s.kind === 'books' && s.enabled && s.implemented && Object.hasOwn(SOURCE_FILTER_LABELS, s.id)
  );
  
  const [page, setPage] = useState(1);
  const [source, setSource] = useState<BookSourceFilter>('all');
  const [hasSearched, setHasSearched] = useState(false);
  const [previewBook, setPreviewBook] = useState<PreviewBook | null>(null);
  const searchScope = JSON.stringify([source, searchQuery, filters]);
  const previousScope = useRef(searchScope);
  const scopeChanged = previousScope.current !== searchScope;
  const requestedPage = useRef(0);
  if (scopeChanged) {
    previousScope.current = searchScope;
    requestedPage.current = 0;
  }
  const visibleResults = source === 'all' ? results : results.filter((book) => book.source === source);

  useEffect(() => {
    if (source !== 'all' && !enabledBookSources.some((s) => s.id === source)) {
      setSource('all');
    }
  }, [enabledBookSources, source]);
  
  const { success: showSuccessToast, error: showErrorToast } = useToast();

  const { ref: loadMoreRef, inView } = useInView({
    threshold: 0.1,
    rootMargin: '400px',
  });

  const doSearch = useCallback((p: number = 1) => {
    if (source === 'all' && !searchQuery && Object.keys(filters).length === 0) {
      return;
    }
    
    window.clearTimeout(searchTimeout.current);
    setHasSearched(true);
    setPage(p);
    search(searchQuery, p, filters, source);
  }, [searchQuery, filters, search, source]);

  useEffect(() => {
    setHasSearched(false);
    setPage(1);
    
    window.clearTimeout(searchTimeout.current);
    
    if (source !== 'all') {
      search(searchQuery, 1, filters, source);
      setHasSearched(true);
    } else if (searchQuery || Object.keys(filters).length > 0) {
      searchTimeout.current = window.setTimeout(() => {
        search(searchQuery, 1, filters, source);
        setHasSearched(true);
      }, 500);
    } else {
      clear();
    }
    
    return () => {
      window.clearTimeout(searchTimeout.current);
    };
  }, [searchQuery, filters, source, clear]);

  // Infinite scroll
  useEffect(() => {
    if (inView && !scopeChanged && !loading && hasSearched && hasMore && requestedPage.current < page + 1) {
      requestedPage.current = page + 1;
      doSearch(page + 1);
    }
  }, [inView, scopeChanged, page, loading, hasSearched, hasMore, doSearch]);

  const toPreview = (book: UnifiedSearchResult): PreviewBook => ({
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl,
      source: book.source,
      downloadUrl: book.source === 'annas-archive' ? book.id : book.downloadUrl || book.id,
      contentId: book.sourceContentId || book.id,
      downloadMode: book.downloadMode || (book.source === 'royalroad' || book.source === 'scribblehub' ? 'serialEpub' : undefined),
      format: book.format || 'epub',
      language: book.language,
      size: book.size,
      mirrors: book.mirrors,
  });

  const handleDownload = async (book: PreviewBook) => {
    const downloads = useOnlineDownloadStore.getState();
    const isSerial = book.downloadMode === 'serialEpub';
    const contentId = book.contentId || book.downloadUrl;
    let targetId = isSerial ? `${book.source}:${contentId}` : book.source === 'libgen' ? contentId : book.downloadUrl;
    const inFlight = (status: string) => ['queued', 'resolving', 'downloading', 'assembling', 'importing'].includes(status);
    if (isSerial
      ? Object.values(downloads.downloads).some((item) => item.jobType === 'serialEpub' && item.sourceId === book.source && item.contentId === contentId && inFlight(item.status))
      : inFlight(downloads.downloads[targetId]?.status || '')) return;
    const previous = downloads.downloads[targetId];
    if (!isSerial && previous?.status === 'completed' && previous.libraryPath) {
      if (await openImportedBook(previous.libraryPath)) return;
      if (inFlight(useOnlineDownloadStore.getState().downloads[targetId]?.status ?? '')) return;
    }
    downloads.registerDownload(targetId, book.title, isSerial ? 'chapters' : 'bytes', !isSerial);
    downloads.setDownload(targetId, {
      target_id: targetId,
      status: isSerial ? 'queued' : book.source === 'libgen' ? 'resolving' : 'downloading',
      downloaded_bytes: 0, total_bytes: null, title: book.title,
      ...(isSerial ? { unit: 'chapters' as const, jobType: 'serialEpub' as const, sourceId: book.source, contentId } : {}),
      managedImport: !isSerial,
    });
    try {
      let result;
      if (isSerial && (book.source === 'royalroad' || book.source === 'scribblehub')) {
        const job = await api.startSourceDownload({ kind: 'serialEpub', sourceId: book.source, contentId });
        downloads.clearDownload(targetId);
        targetId = job.jobId;
        const live = useOnlineDownloadStore.getState();
        const existing = live.downloads[targetId];
        if (!existing || ['paused', 'error', 'cancelled'].includes(existing.status)) live.setSourceDownloadJob(job);
        return;
      } else if (book.source === 'gutenberg') {
        result = await downloadAndImportGutenberg(book.downloadUrl, book.title);
      } else if (book.source === 'annas-archive') {
        result = await downloadAndImportAnnas(book.downloadUrl, book.title);
      } else if (book.source === 'libgen') {
        const filePath = await api.sourceDownloadBook('libgen', contentId, book.title);
        useOnlineDownloadStore.getState().setDownload(targetId, {
          target_id: targetId, status: 'importing', downloaded_bytes: 0, total_bytes: null,
          title: book.title, managedImport: true,
        });
        result = await api.importBooks([filePath]);
      } else {
        throw new Error(`Downloads are not supported for ${book.source}.`);
      }
      if (result.success.length > 0 || result.duplicates.length > 0) {
        void useLibraryStore.getState().loadInitialBooks();
        useOnlineDownloadStore.getState().setDownload(targetId, {
          ...useOnlineDownloadStore.getState().downloads[targetId],
          target_id: targetId, status: 'completed', title: book.title,
          libraryPath: result.success[0] ?? result.duplicates[0],
        });
        const path = result.success[0] ?? result.duplicates[0];
        useToastStore.getState().addToast({
          title: result.success.length ? 'Added to library' : 'Already in library',
          description: book.title, variant: 'success', duration: 6500,
          action: { label: 'Open', onClick: () => void openImportedBook(path) },
        });
      }
      if (result.failed && result.failed.length > 0) {
        const message = result.failed[0][1] || 'Unknown error occurred during import.';
        useOnlineDownloadStore.getState().setDownload(targetId, {
          target_id: targetId, status: 'error', downloaded_bytes: 0, total_bytes: null, title: book.title, managedImport: !isSerial, error: message,
        });
        showErrorToast(book.source === 'libgen' ? 'LibGen Import Failed' : 'Import Failed', message);
      }
      if (result.previouslyDeleted?.length && !result.success.length && !result.duplicates.length && !result.failed.length) {
        const message = 'This file was previously deleted from your library. Restore it from the library import dialog.';
        useOnlineDownloadStore.getState().setDownload(targetId, {
          target_id: targetId, status: 'error', downloaded_bytes: 0, total_bytes: null, title: book.title, managedImport: !isSerial, error: message,
        });
        showErrorToast('Import Skipped', message);
      }
      if (!result.success.length && !result.duplicates.length && !result.failed.length && !result.previouslyDeleted?.length) {
        const message = 'The download finished, but the book was not added to your library.';
        useOnlineDownloadStore.getState().setDownload(targetId, {
          target_id: targetId, status: 'error', downloaded_bytes: 0, total_bytes: null, title: book.title, managedImport: !isSerial, error: message,
        });
        showErrorToast('Import Failed', message);
      }
    } catch (err: any) {
      const message = sourceMessage(err);
      useOnlineDownloadStore.getState().setDownload(targetId, {
        target_id: targetId,
        status: 'error',
        downloaded_bytes: 0,
        total_bytes: null,
        title: book.title,
        managedImport: !isSerial,
        error: message,
      });
      showErrorToast(book.source === 'libgen' ? 'LibGen Download Failed' : 'Download Failed', message);
    }
  };

  const handleAddToWishlist = async (book: PreviewBook) => {
    try {
      showSuccessToast('Adding...', `Adding ${book.title} to wishlist`);
      
      const newBook = {
        uuid: crypto.randomUUID(),
        title: book.title,
        authors: book.author ? [{ name: book.author }] : [],
        file_path: `shiori-wishlist://${book.downloadUrl}`,
        file_format: book.format || 'epub',
        is_wishlist: true,
        cover_path: book.coverUrl,
        reading_status: 'planning',
        added_date: new Date().toISOString(),
        modified_date: new Date().toISOString(),
        language: book.language || 'en',
        domain: book.source,
      };

      const result = await invoke('add_book', { book: newBook });
      showSuccessToast('Added to Wishlist', `${book.title} has been added to your reading plan.`);
    } catch (err: any) {
      showErrorToast('Failed to Add', getErrorMessage(err) || 'Could not add to wishlist.');
    }
  };

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const hasFilters = Object.keys(filters || {}).length > 0;

  return (
    <div className="flex flex-col h-full bg-background relative z-10">
      {/* ── Mobile Search Header ── */}
      <div className="md:hidden">
        <OnlineSearchHeader 
          kind="books"
          title="Online Library"
          subtitle={
            enabledBookSources.length > 0
              ? `Search ${enabledBookSources.map((s) => s.name.replace(' (Planned)', '')).join(', ')}`
              : 'Multi-Source Book Catalog'
          }
          searchValue={searchQuery}
          loading={loading}
          disabled={false}
          onSearchValueChange={(val) => useOnlineSearchStore.getState().setQuery('online-books', val)}
          onSubmit={() => doSearch(1)}
        />
      </div>

      <nav aria-label="Book sources" className="flex gap-2 overflow-x-auto px-3 pb-2 md:hidden">
        {[{ id: 'all', name: 'All sources' }, ...enabledBookSources].map(s => (
          <button key={s.id} type="button" aria-pressed={source === s.id}
            onClick={() => setSource(s.id as BookSourceFilter)}
            className="min-h-11 shrink-0 rounded-full bg-secondary px-4 text-xs font-semibold aria-pressed:bg-primary aria-pressed:text-primary-foreground">
            {SOURCE_FILTER_LABELS[s.id] ?? s.name}{s.id !== 'all' && <SourceStatus id={s.id} />}
          </button>
        ))}
      </nav>
      {/* ── Desktop Unified Compact Toolbar ── */}
      <div className="hidden md:flex flex-wrap items-center justify-between gap-4 lg:gap-6 px-6 lg:px-10 py-3.5 border-b border-border/50 bg-background/85 dark:bg-background/85 backdrop-blur-2xl sticky top-0 z-30 transition-colors shadow-xs">
        {/* Left: Segmented Source Selector Pills */}
        <div className="flex max-w-full overflow-x-auto whitespace-nowrap items-center gap-1.5 p-1.5 bg-card/85 rounded-full border border-border/60 backdrop-blur-xl shadow-xs shrink-0">
          <button
            type="button"
              onClick={() => {
                setSource('all');
                setPage(1);
                setHasSearched(false);
            }}
            className={cn(
              "relative flex items-center gap-2 rounded-full px-4 py-2 text-xs sm:text-sm font-bold transition-all duration-200 cursor-pointer select-none",
              source === 'all'
                ? "bg-primary text-primary-foreground shadow-sm shadow-primary/25"
                : "text-muted-foreground hover:text-foreground hover:bg-accent/60"
            )}
          >
            <Globe className="w-4 h-4 stroke-[2.2]" />
            <span>All Sources</span>
          </button>
          {enabledBookSources.map((s) => {
            const IconComp = SOURCE_ICONS[s.id] || Globe;
            const label = SOURCE_FILTER_LABELS[s.id] ?? s.name;
            const isActive = source === s.id;

            return (
              <button
                type="button"
                key={s.id}
                onClick={() => {
                  setSource(s.id as BookSourceFilter);
                  setPage(1);
                }}
                className={cn(
                  "relative flex items-center gap-2 rounded-full px-4 py-2 text-xs sm:text-sm font-bold transition-all duration-200 cursor-pointer select-none",
                  isActive
                    ? "bg-primary text-primary-foreground shadow-sm shadow-primary/25"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent/60"
                )}
              >
                <IconComp className={cn("w-4 h-4 stroke-[2.2]", isActive ? "text-primary-foreground" : "text-primary")} />
                <span>{label}</span><SourceStatus id={s.id} />
              </button>
            );
          })}
        </div>

        {/* Center: Search Bar with Filters & Submit Action */}
        <div className="flex-1 max-w-2xl lg:max-w-3xl relative group">
          <div className="flex items-center bg-card/75 hover:bg-card focus-within:bg-card border border-border/50 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15 rounded-2xl p-1.5 transition-all duration-300 shadow-xs backdrop-blur-xl">
            <Search className="w-5 h-5 text-muted-foreground ml-3.5 shrink-0 transition-colors duration-300 group-focus-within:text-primary stroke-[2.2]" />
            <input
              value={searchQuery}
              onChange={(e) => useOnlineSearchStore.getState().setQuery('online-books', e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') doSearch(1);
              }}
              placeholder="Search online books by title or author..."
              className="w-full bg-transparent border-none outline-none text-sm md:text-base font-semibold text-foreground placeholder:text-muted-foreground/50 focus:ring-0 py-2 px-3.5 h-10 transition-all"
            />
            
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  useOnlineSearchStore.getState().setQuery('online-books', '');
                  setHasSearched(false);
                }}
                className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg hover:bg-accent transition-colors mr-1.5 cursor-pointer"
                title="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            <div className="flex items-center gap-2 shrink-0 pr-1">
              <button
                type="button"
                onClick={() => setAdvancedOpen(true)}
                className={cn(
                  "p-2.5 rounded-xl transition-all flex items-center justify-center cursor-pointer",
                  hasFilters
                    ? "bg-primary/20 text-primary hover:bg-primary/30 border border-primary/25 shadow-inner"
                    : "text-muted-foreground hover:text-foreground hover:bg-secondary/60 bg-transparent"
                )}
                title="Advanced Filters"
              >
                <Filter className="w-4 h-4 stroke-[2.2]" />
              </button>
              <button
                type="button"
                onClick={() => doSearch(1)}
                disabled={loading || (!searchQuery.trim() && !hasFilters)}
                className="px-5 py-2 text-sm rounded-xl bg-primary text-primary-foreground font-bold hover:bg-primary/90 disabled:opacity-40 transition-all shadow-xs shadow-primary/20 active:scale-95 cursor-pointer h-10"
              >
                Search
              </button>
            </div>
          </div>
        </div>

        {/* Right: Downloads Button */}
        <div className="flex items-center gap-2 shrink-0">
          <DownloadsButton />
        </div>
      </div>

      <AdvancedOnlineSearchDialog 
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        onSearch={() => doSearch(1)}
      />

            {source === 'all' && !searchQuery && Object.keys(filters).length === 0 ? (
        <OnlineBooksDashboard
          gutenbergEnabled={enabledBookSources.some(s => s.id === 'gutenberg')}
          onDownload={handleDownload}
          onFind={(title) => useOnlineSearchStore.getState().setQuery('online-books', title)}
        />
      ) : (
        <div className={cn("flex-1 overflow-y-auto scroll-smooth", isMobile ? "pb-28 p-3 sm:p-6" : "p-6")}>
          <div className="max-w-[1600px] mx-auto">
            {error && (
              <div className="bg-red-500/10 text-red-500 p-4 rounded-lg mb-6 border border-red-500/20">
                {error}
                <button type="button" className="ml-3 font-semibold underline" disabled={loading} onClick={() => doSearch(1)}>Retry</button>
              </div>
            )}

            {sourceWarnings.map((warning) => (
              <div key={warning.sourceId} role="status" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-500/10 text-amber-700 dark:text-amber-300 p-4 rounded-xl mb-4 border border-amber-500/25">
                <p className="text-sm">{warning.message} Verify the source to retry.</p>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void solveCfChallenge(warning.verificationUrl, 'visible').then((result) => {
                    if (result.success) doSearch(1);
                    else showErrorToast('Verification Needed', result.message);
                  }).catch((err) => showErrorToast('Verification Failed', getErrorMessage(err)))}
                  className="shrink-0 min-h-10 px-4 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-sm font-semibold transition-colors disabled:opacity-50"
                >
                  Verify and retry
                </button>
              </div>
            ))}

            {visibleResults.length > 0 ? (
              <div className="grid grid-cols-2 min-[480px]:grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 md:gap-6">
                {visibleResults.map((book) => {
                  const preview = toPreview(book);
                  const contentId = preview.contentId || book.id;
                  const serial = preview.downloadMode === 'serialEpub';
                  return (
                    <ModernBookCard
                      key={`${book.source}-${book.id}`}
                      sourceId={book.source}
                      id={book.id}
                      title={book.title}
                      author={book.author}
                      coverUrl={book.coverUrl}
                      format={book.format}
                      year={book.year}
                      sourceLabel={SOURCE_FILTER_LABELS[book.source]}
                      action={serial ? 'Download EPUB' : 'Download'}
                      downloadId={serial ? `${book.source}:${contentId}` : book.source === 'libgen' ? contentId : preview.downloadUrl}
                      serialId={serial ? contentId : undefined}
                      onAction={() => void handleDownload(preview)}
                      onFindGutenberg={book.source === 'libgen' && enabledBookSources.some(s => s.id === 'gutenberg')
                        ? () => {
                            const store = useOnlineSearchStore.getState();
                            store.setFilters('online-books', {});
                            store.setQuery('online-books', book.title);
                            setPreviewBook(null);
                            setSource('gutenberg');
                          }
                        : undefined}
                      onClick={() => setPreviewBook(preview)}
                    />
                  );
                })}
              </div>
            ) : !loading && hasSearched && !error ? (
              <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
                <Compass className="w-12 h-12 mb-4 opacity-20" />
                <p className="text-lg">{searchQuery || Object.keys(filters).length ? 'No books found for this search.' : `No ${SOURCE_FILTER_LABELS[source] ?? source} books found.`}</p>
                <p className="text-sm opacity-70">{searchQuery || Object.keys(filters).length ? 'Try using different keywords or removing filters.' : `Try searching ${SOURCE_FILTER_LABELS[source] ?? source} for a title or author.`}</p>
              </div>
            ) : null}

            {loading && (
              <div className="mt-8">
                <SkeletonGrid count={12} />
              </div>
            )}

            <div ref={loadMoreRef} className="h-20 w-full" />
          </div>
        </div>
      )}

      {previewBook && (
        <OnlineBookSidePanel
          book={previewBook}
          onClose={() => setPreviewBook(null)}
          onDownload={() => {
            handleDownload(previewBook);
            setPreviewBook(null);
          }}
        />
      )}
    </div>
  );
}
