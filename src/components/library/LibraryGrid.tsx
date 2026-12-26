/**
 * LibraryGrid — Shiori v3.1 (performance)
 *
 * CSS Grid auto-fill + IntersectionObserver lazy entrance.
 * Domain filtering: books vs manga is hard-separated.
 * Staggered card animation based on render index.
 *
 * Performance improvements vs v3.0:
 * - coverSize read once at grid level, passed as prop (removes N Zustand subscriptions)
 * - onFavorite memoized with useCallback (stable reference across renders)
 * - handleOpen uses a Map lookup instead of O(n) Array.find()
 * - cover prefetch is windowed to virtual rows (not full dataset)
 */

import { useMemo, useRef, useEffect, useState, useCallback } from "react";
import { motion } from "framer-motion";
import type { Book } from "@/lib/tauri";
import { api } from "@/lib/tauri";
import { PremiumBookCard } from "./ModernBookCard";
import { SeriesCard } from "./SeriesCard";
import { BulkActionBar } from "./BulkActionBar";
import { BulkShelfDialog } from "./BulkShelfDialog";
import { SeriesAssignmentDialog } from "./SeriesAssignmentDialog";
import { BatchConvertDialog } from "../conversion/BatchConvertDialog";
import { useLibraryStore, countActiveFilterCriteria } from "@/store/libraryStore";
import { Heart, BookOpen, CheckCircle2, PauseCircle, X, Filter } from "lucide-react";
import type { DomainView } from "@/store/uiStore";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useGroupedLibrary, type SeriesGroup } from "@/hooks/useGroupedLibrary";
import { useIsMobile } from "@/hooks/useIsMobile";
import {
  IconBookOpen,
  IconManga,
  IconImportBook,
  IconImportManga,
} from "@/components/icons/ShioriIcons";
import { usePreferencesStore } from "@/store/preferencesStore";
import { prefetchCovers } from "@/lib/coverCache";
import { MobileStickyHeader } from "../layout/MobileStickyHeader";

// Stable sentinel: when no batch dialog is open the grid subscribes to this
// instead of the live selection Set, so per-card selection toggles don't
// re-render the virtualized grid.
const EMPTY_SELECTION: ReadonlySet<number> = new Set();

import { cn, isMangaDomain } from "@/lib/utils";

const COVER_PREFETCH_BATCH_LIMIT = 120;

interface LibraryGridProps {
  books: Book[];
  currentDomain?: DomainView;
  onBookClick?: (bookId: number) => void;
  onViewDetails?: (bookId: number) => void;
  onEditBook?: (bookId: number) => void;
  onDeleteBook?: (bookId: number) => void;
  onAddToShelf?: (bookId: number) => void;
  onManageTags?: (bookId: number) => void;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  onOpenAdvancedFilter?: () => void;

  onImport?: () => void;
  onViewSeries?: (series: SeriesGroup) => void;

  hasMoreOverride?: boolean;
  isLoadingOverride?: boolean;
  onLoadMoreOverride?: () => void;
}

// ─── Domain Empty State ──────────────────────
interface EmptyStateProps {
  domain: DomainView;
  hasFilters: boolean;
  onImport?: () => void;
}

const EmptyState = ({ domain, hasFilters, onImport }: EmptyStateProps) => {
  const isMangaComics = domain === "manga_comics";

  const iconVariants = {
    initial: { y: 0 },
    animate: {
      y: [-8, 8, -8],
      transition: { duration: 6, repeat: Infinity, ease: "easeInOut" },
    },
  };

  if (hasFilters) {
    return (
      <div className="flex flex-col items-center justify-center h-full py-20 text-center gap-3">
        <motion.div
          variants={iconVariants as any}
          initial="initial"
          animate="animate"
          className="w-14 h-14 rounded-2xl bg-muted/80 backdrop-blur-sm border border-border/50 shadow-sm flex items-center justify-center"
        >
          {isMangaComics ? (
            <IconManga size={28} className="text-muted-foreground/60" />
          ) : (
            <IconBookOpen size={28} className="text-muted-foreground/60" />
          )}
        </motion.div>
        <div className="mt-2">
          <p className="text-sm font-semibold text-foreground">No results</p>
          <p className="text-xs text-muted-foreground mt-1">
            Try clearing your filters
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center h-full py-20 text-center gap-4 px-8">
      <motion.div
        variants={iconVariants as any}
        initial="initial"
        animate="animate"
        className="w-16 h-16 rounded-2xl bg-primary/5 border border-primary/20 shadow-inner flex items-center justify-center relative"
      >
        <div className="absolute inset-0 bg-primary/10 rounded-2xl blur-xl" />
        {isMangaComics ? (
          <IconManga size={32} className="text-primary/70 relative z-10" />
        ) : (
          <IconBookOpen size={32} className="text-primary/70 relative z-10" />
        )}
      </motion.div>
      <div className="mt-2">
        <p className="text-base font-semibold text-foreground">
          {isMangaComics
            ? "Your manga & comics library is empty"
            : "Your book library is empty"}
        </p>
        <p className="text-sm text-muted-foreground mt-1.5 max-w-[280px] mx-auto leading-relaxed">
          {isMangaComics
            ? "Import CBZ or CBR archives to start reading manga and comics here."
            : "Import ePub, PDF, or other ebook formats to get started."}
        </p>
      </div>
      {onImport && (
        <button
          onClick={onImport}
          className="mt-2 flex items-center gap-2 h-9 px-5 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all"
        >
          {isMangaComics ? (
            <IconImportManga size={16} />
          ) : (
            <IconImportBook size={16} />
          )}
          Import Books/Manga/Comics
        </button>
      )}
    </div>
  );
};

// ─── Grid ─────────────────────────────────────
export function LibraryGrid({
  books,
  currentDomain = "books",
  onBookClick,
  onViewDetails,
  onEditBook,
  onDeleteBook,
  onAddToShelf,
  onManageTags,
  searchQuery = "",
  onSearchChange = () => {},
  onOpenAdvancedFilter = () => {},

  onImport,
  onViewSeries,
  hasMoreOverride,
  isLoadingOverride,
  onLoadMoreOverride,
}: LibraryGridProps) {
  const setSelectedBook = useLibraryStore((state) => state.setSelectedBook);
  const toggleBookSelection = useLibraryStore(
    (state) => state.toggleBookSelection,
  );
  const storeBooks = useLibraryStore((state) => state.books);
  const [bulkConvertOpen, setBulkConvertOpen] = useState(false);
  const [bulkShelfOpen, setBulkShelfOpen] = useState(false);
  const [bulkSeriesOpen, setBulkSeriesOpen] = useState(false);

  // The grid only needs the selection *identity* for the batch dialogs below.
  // BulkActionBar holds its own subscription for the bar UI. Subscribing to the
  // whole Set here re-rendered the entire virtualized grid on every selection
  // toggle (the Set is recreated per mutation). When no batch dialog is open,
  // return a stable empty sentinel so toggles don't touch the grid at all.
  const batchDialogsOpen = bulkConvertOpen || bulkShelfOpen || bulkSeriesOpen;
  const selectedBookIds = useLibraryStore((s) =>
    batchDialogsOpen ? s.selectedBookIds : EMPTY_SELECTION,
  );
  const storeHasMore = useLibraryStore((state) => state.hasMore);
  const storeIsLoading = useLibraryStore((state) => state.isLoading);
  const storeLoadMoreBooks = useLibraryStore((state) => state.loadMoreBooks);

  const hasMore = hasMoreOverride !== undefined ? hasMoreOverride : storeHasMore;
  const isLoading = isLoadingOverride !== undefined ? isLoadingOverride : storeIsLoading;
  const loadMoreBooks = onLoadMoreOverride !== undefined ? onLoadMoreOverride : storeLoadMoreBooks;

  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite);
  const activeFilters = useLibraryStore((state) => state.activeFilters);
  const clearFilters = useLibraryStore((state) => state.clearFilters);
  // Read preferences once at grid level — avoids N subscriptions inside each card
  const libraryDensity = usePreferencesStore(
    (state) => state.preferences?.libraryDensity,
  );
  const coverSize = usePreferencesStore(
    (state) => state.preferences?.coverSize ?? "medium",
  );
  const autoGroupManga = usePreferencesStore(
    (state) => state.preferences?.autoGroupManga,
  );
  
  const isMobile = useIsMobile();

  const baseDensityColumnSize =
    libraryDensity === "compact"
      ? 140
      : libraryDensity === "spacious"
        ? 240
        : 180;
        
  // Scale down column size slightly on mobile for better fit
  const densityColumnSize = isMobile ? Math.min(baseDensityColumnSize, 140) : baseDensityColumnSize;

  const [containerWidth, setContainerWidth] = useState(0);
  const [columns, setColumns] = useState(6);

  const estimatedRowHeight = useMemo(() => {
    // Info strip is now inside the cover image, so it takes 0 extra vertical space
    const infoStripHeight = 0;
    
    if (!containerWidth || columns === 0) {
      const coverHeight = densityColumnSize * 1.5; // 2:3 aspect ratio
      const rowPadding = 16; // 8px top + 8px bottom
      return Math.ceil(coverHeight + infoStripHeight + rowPadding);
    }

    // Row has padding "16px" (32px total horiz) and gap "16px"
    const horizontalPadding = 32;
    const totalGapWidth = (columns - 1) * 16;
    const availableWidth = containerWidth - horizontalPadding - totalGapWidth;
    
    // Calculate exact rendered width of each column to perfectly match the CSS flex grid
    const actualColumnWidth = availableWidth / columns;
    const actualCoverHeight = actualColumnWidth * 1.5;
    
    const rowPadding = 16; // 8px top + 8px bottom
    return Math.ceil(actualCoverHeight + infoStripHeight + rowPadding);
  }, [containerWidth, columns, densityColumnSize]);

  const [isFirstSeries, setIsFirstSeries] = useState(true);
  const prefetchedCoverIdsRef = useRef<Set<number>>(new Set());

  // Hard domain filter — strict separation between books, manga & comics
  const visibleLibrary = useMemo(() => {
    return books.filter((book) => {
      const isMangaComics = isMangaDomain(book);
      
      if (currentDomain === "manga_comics") return isMangaComics;
      // Default 'books' domain
      return !isMangaComics;
    });
  }, [books, currentDomain]);

  // Group books and manga when auto-grouping is enabled.
  const groupedItems = useGroupedLibrary(
    visibleLibrary,
    autoGroupManga !== false,
  );

  // O(1) book lookup by ID (replaces O(n) Array.find on every click)
  const bookById = useMemo(() => {
    const map = new Map<number, Book>();
    for (const book of books) {
      if (book.id != null) map.set(book.id, book);
    }
    return map;
  }, [books]);

  const handleOpen = useCallback(
    (bookId: number) => {
      const book = bookById.get(bookId);
      if (book) setSelectedBook(book);
      onBookClick?.(bookId);
    },
    [bookById, setSelectedBook, onBookClick],
  );

  // Stable favorite handler — not recreated on every render
  const handleFavorite = useCallback(
    async (id: number) => {
      await api.toggleBookFavorite(id);
      toggleFavorite(id);
    },
    [toggleFavorite],
  );

  const isEmpty = visibleLibrary.length === 0;

  // Books behind the current bulk selection (from the full loaded library,
  // not just the filtered/visible page) — snapshot for the dialogs.
  const selectedBooks = useMemo(
    () => !selectedBookIds.size ? [] : storeBooks.filter((book) => book.id != null && selectedBookIds.has(book.id)),
    [storeBooks, selectedBookIds],
  );
  const selectedBookIdsList = useMemo(
    () => selectedBooks.map((book) => book.id as number),
    [selectedBooks],
  );
  const visibleBookIds = useMemo(
    () => {
      const ids: number[] = [];
      if (selectedBookIds.size) {
        for (const book of visibleLibrary) if (book.id != null) ids.push(book.id);
      }
      return ids;
    },
    [visibleLibrary, selectedBookIds.size > 0],
  );

  const handleEditBook = useCallback((id: number) => onEditBook?.(id), [onEditBook]);
  const handleDeleteBook = useCallback((id: number) => onDeleteBook?.(id), [onDeleteBook]);

  const handleToggleSeriesSelection = useCallback((series: SeriesGroup) => {
    const bookIds = series.books.map((b) => b.id).filter((id): id is number => id != null);
    if (bookIds.length === 0) return;
    const current = useLibraryStore.getState().selectedBookIds;
    const allSelected = bookIds.every((id) => current.has(id));
    const next = new Set(current);
    if (allSelected) {
      for (const id of bookIds) next.delete(id);
    } else {
      for (const id of bookIds) next.add(id);
    }
    useLibraryStore.setState({ selectedBookIds: next });
  }, []);

  const [parentEl, setParentEl] = useState<HTMLDivElement | null>(null);

  // First-frame correctness: initialize width/columns from the REAL container
  // width before the virtualizer renders, so the first pass never uses stale
  // defaults (a stale column count on mount hid whole rows until a refresh).
  useEffect(() => {
    if (!parentEl) return;
    const width = parentEl.clientWidth;
    if (width > 0) {
      const minCols = (isMobile && libraryDensity === "spacious") ? 1 : 2;
      setContainerWidth(width);
      setColumns(Math.max(minCols, Math.floor(width / densityColumnSize)));
    }
  }, [parentEl, densityColumnSize, isMobile, libraryDensity]);

  useEffect(() => {
    if (!parentEl) return;

    // Batch resize updates to one set per animation frame — a raw state
    // update per observer callback can double-paint on rapid container
    // resizes (rotation, split-view drag, window snap).
    let raf = 0;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (!width) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setContainerWidth(width);
        // Force at least 2 columns on mobile for normal density, but allow 1 if spacious
        const minCols = (isMobile && libraryDensity === "spacious") ? 1 : 2;
        setColumns(Math.max(minCols, Math.floor(width / densityColumnSize)));
      });
    });

    observer.observe(parentEl);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [parentEl, densityColumnSize, isMobile, libraryDensity]);

  const rowsCount = Math.ceil(groupedItems.length / columns);

  // TanStack Virtual v3 is compatible with React 19
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: rowsCount,
    getScrollElement: () => parentEl,
    estimateSize: () => estimatedRowHeight,
    overscan: 3,
  });
  const gridRowVirtualizer = rowVirtualizer;

  const virtualItems = rowVirtualizer.getVirtualItems();
  const lastItem = virtualItems[virtualItems.length - 1];

  // ── Single grid-level IntersectionObserver ──────────────────────────────
  // One observer (root = the scroll container) drives lazy cover reveals for
  // every card, replacing the old per-card observers (hundreds of native
  // observers = JS↔native churn on Android WebView). Intersecting wrappers are
  // batched into a single window event; cards reveal themselves on match.
  const revealObserverRef = useRef<IntersectionObserver | null>(null);
  const observedWrappersRef = useRef<Map<string, HTMLElement>>(new Map());

  useEffect(() => {
    if (!parentEl) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const ids: string[] = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = entry.target.getAttribute("data-book-id");
          if (id) ids.push(id);
        }
        if (ids.length > 0) {
          window.dispatchEvent(
            new CustomEvent("shiori:reveal-cover", { detail: { ids } }),
          );
        }
      },
      { root: parentEl, threshold: 0.05 },
    );
    revealObserverRef.current = observer;
    return () => {
      observer.disconnect();
      observedWrappersRef.current.clear();
    };
  }, [parentEl]);

  // Content signature of the currently mounted window: the cell ids actually
  // rendered inside the virtual rows. When list content changes (imports,
  // refetch, domain refilter) cards REMOUNT under the same row-index window —
  // row indexes alone never change, so the sync must also key on content or
  // remounted wrappers are never .observe()d and stay invisible at
  // opacity: 0. The joined string is stable across plain re-renders; it only
  // changes when the mounted content actually changes, and re-running the
  // sync is O(mounted rows) since observe() is idempotent.
  const mountedContentKey = useMemo(() => {
    return virtualItems
      .map((v) => {
        const start = v.index * columns;
        return groupedItems
          .slice(start, start + columns)
          .map((item) => `${item.type}:${item.data.id}`)
          .join("+");
      })
      .join(",");
  }, [virtualItems, groupedItems, columns]);

  useEffect(() => {
    const observer = revealObserverRef.current;
    if (!observer || !parentEl) return;
    const observed = observedWrappersRef.current;

    // Snapshot the currently mounted wrappers (key → element).
    const live = new Map<string, HTMLElement>();
    parentEl.querySelectorAll<HTMLElement>("[data-book-id]").forEach((el) => {
      const key = el.getAttribute("data-book-id")!;
      live.set(key, el);
    });

    // Unobserve detached/stale wrappers FIRST: a remounted wrapper (same id
    // re-rendered at a new row after an import/refilter) still sits in the
    // observed map under its old element, so it must be evicted before the
    // observe pass below, or the fresh wrapper is skipped and never revealed.
    for (const [key, el] of observed) {
      if (!live.has(key) || !el.isConnected) {
        observer.unobserve(el);
        observed.delete(key);
      }
    }

    // Observe every live wrapper that isn't tracked yet (idempotent).
    const newlyObserved: { key: string; el: HTMLElement }[] = [];
    for (const [key, el] of live) {
      if (!observed.has(key)) {
        observed.set(key, el);
        observer.observe(el);
        newlyObserved.push({ key, el });
      }
    }

    // Safety net: a freshly observed wrapper that is already fully inside the
    // parent's visible viewport must not wait for the observer's async
    // initial report (missed for wrappers mounted mid-scroll or replaced by
    // a refetch) — reveal it right away. Only NEW keys, batched into the same
    // event shape the observer callback dispatches. Use offset metrics to avoid
    // layout thrashing (getBoundingClientRect forces synchronous reflow on every item).
    if (newlyObserved.length === 0) return;
    const parentTop = parentEl.scrollTop;
    const parentBottom = parentTop + parentEl.clientHeight;
    const ids: string[] = [];
    for (const { key, el } of newlyObserved) {
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (bottom >= parentTop - 100 && top <= parentBottom + 100) {
        ids.push(key);
      }
    }
    if (ids.length > 0) {
      window.dispatchEvent(
        new CustomEvent("shiori:reveal-cover", { detail: { ids } }),
      );
    }
  }, [parentEl, mountedContentKey, columns]);

  useEffect(() => {
    if (!lastItem) return;

    if (lastItem.index >= rowsCount - 2 && hasMore && !isLoading) {
      loadMoreBooks();
    }
  }, [lastItem, hasMore, isLoading, loadMoreBooks, rowsCount]);

  // Windowed cover prefetch: only prefetch books in/near current virtual rows.
  useEffect(() => {
    if (virtualItems.length === 0) return;

    const idsToPrefetch: number[] = [];

    for (const virtualRow of virtualItems) {
      const startIndex = virtualRow.index * columns;
      const rowItems = groupedItems.slice(startIndex, startIndex + columns);

      for (const item of rowItems) {
        if (item.type === "book") {
          if (item.data.id != null) idsToPrefetch.push(item.data.id);
          continue;
        }

        const firstVolumeId = item.data.books[0]?.id;
        if (firstVolumeId != null) idsToPrefetch.push(firstVolumeId);
      }
    }

    if (idsToPrefetch.length === 0) return;

    const uniqueNewIds = Array.from(new Set(idsToPrefetch)).filter(
      (id) => !prefetchedCoverIdsRef.current.has(id),
    );
    if (uniqueNewIds.length === 0) return;

    const batch = uniqueNewIds.slice(0, COVER_PREFETCH_BATCH_LIMIT);
    for (const id of batch) prefetchedCoverIdsRef.current.add(id);

    void prefetchCovers(batch);
  }, [virtualItems, groupedItems, columns]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      className={cn("flex flex-col h-full w-full relative overflow-y-auto", isMobile ? "pb-28" : "pb-4")}
      ref={setParentEl}
    >
      <MobileStickyHeader 
        searchQuery={searchQuery} 
        onSearchChange={onSearchChange} 
        onOpenAdvancedFilter={onOpenAdvancedFilter}
      />

      {/* ── Active Filter Chip Bar ── */}
      {activeFilters && countActiveFilterCriteria(activeFilters) > 0 && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          className="flex items-center gap-2 px-3.5 sm:px-4 py-2 mx-3 sm:mx-4 my-1.5 rounded-2xl bg-card/85 backdrop-blur-md border border-border/70 shadow-xs shrink-0 select-none z-10"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground shrink-0">
            <Filter size={13} className="text-primary" />
            <span className="hidden sm:inline">Active filter:</span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
            {activeFilters.isFavorite && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-xl bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25 text-xs font-bold shrink-0">
                <Heart size={12} className="fill-current text-rose-500" />
                <span>Favorites</span>
              </span>
            )}

            {activeFilters.readingStatus?.map((status) => (
              <span
                key={status}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-xl text-xs font-bold border shrink-0",
                  status === "reading"
                    ? "bg-primary/15 text-primary border-primary/25"
                    : status === "completed"
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                    : status === "on_hold"
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/25"
                    : "bg-muted text-muted-foreground border-border/60"
                )}
              >
                {status === "reading" && <BookOpen size={12} />}
                {status === "completed" && <CheckCircle2 size={12} />}
                {status === "on_hold" && <PauseCircle size={12} />}
                <span>
                  {status === "reading"
                    ? "Reading"
                    : status === "completed"
                    ? "Completed"
                    : status === "on_hold"
                    ? "On Hold"
                    : status === "planning"
                    ? "Plan to Read"
                    : status}
                </span>
              </span>
            ))}

            {activeFilters.textSearch?.trim() && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-xl bg-secondary/80 text-foreground border border-border/60 text-xs font-medium shrink-0">
                <span>"{activeFilters.textSearch.trim()}"</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={clearFilters}
            className="ml-auto flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0"
            title="Clear active filter"
          >
            <X size={13} />
            <span className="hidden sm:inline">Clear filter</span>
          </button>
        </motion.div>
      )}

      <BulkActionBar
        visibleBookIds={visibleBookIds}
        onConvert={() => setBulkConvertOpen(true)}
        onAddToShelf={() => setBulkShelfOpen(true)}
        onAddToSeries={() => setBulkSeriesOpen(true)}
      />

      <BatchConvertDialog
        open={bulkConvertOpen}
        onOpenChange={setBulkConvertOpen}
        books={selectedBooks}
      />

      <BulkShelfDialog
        open={bulkShelfOpen}
        onOpenChange={setBulkShelfOpen}
        bookIds={selectedBookIdsList}
      />

      <SeriesAssignmentDialog
        open={bulkSeriesOpen}
        onOpenChange={setBulkSeriesOpen}
        bookIds={selectedBookIdsList}
        onAssigned={() => {
          useLibraryStore.getState().clearSelection();
          void useLibraryStore.getState().refreshLibrary();
        }}
      />

      {isEmpty ? (
        isLoading ? (
          <div className="w-full flex-1 flex items-center justify-center p-12 min-h-[300px]">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary" />
          </div>
        ) : (
          <EmptyState
            domain={currentDomain}
            hasFilters={books.length > 0}
            onImport={onImport}
          />
        )
      ) : (
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
          role="grid"
          aria-label={`${currentDomain === "manga_comics" ? "Manga & Comics" : "Books"} library`}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const startIndex = virtualRow.index * columns;
            const rowItems = groupedItems.slice(
              startIndex,
              startIndex + columns,
            );

            return (
              <div
                key={virtualRow.index}
                data-index={virtualRow.index}
                ref={(el) => { if (el) rowVirtualizer.measureElement(el); }}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                  display: "flex",
                  gap: "16px",
                  padding: "8px calc(16px + env(safe-area-inset-right, 0px)) 8px calc(16px + env(safe-area-inset-left, 0px))",
                }}
                role="row"
              >
                {rowItems.map((item, idx) => {
                  const rowDelay = Math.min(virtualRow.index * 60, 300);
                  const colDelay = idx * 15;
                  const itemDelay = rowDelay + colDelay;

                  return (
                    <div
                      key={
                        item.type === "book"
                          ? `book-${item.data.id}`
                          : `series-${item.data.id}`
                      }
                      role="gridcell"
                      data-book-id={item.data.id}
                      style={{ flex: "1 1 0", minWidth: 0 }}
                    >
                      {item.type === "book" ? (
                        <PremiumBookCard
                          book={item.data}
                          coverSize={coverSize}
                          onSelect={toggleBookSelection}
                          onOpen={handleOpen}
                          onViewDetails={onViewDetails}
                          onEdit={handleEditBook}
                          onDelete={handleDeleteBook}
                          onAddToShelf={onAddToShelf}
                          onManageTags={onManageTags}

                          onFavorite={handleFavorite}
                          animationDelay={itemDelay}
                          scrollRoot={parentEl}
                        />
                      ) : (
                        <SeriesCard
                          series={item.data}
                          onSelect={() => handleToggleSeriesSelection(item.data)}
                          onOpen={(series) => {
                            if (isFirstSeries) setIsFirstSeries(false);
                            onViewSeries?.(series);
                          }}
                          animationDelay={itemDelay}
                          scrollRoot={parentEl}
                        />
                      )}
                    </div>
                  );
                })}
                {Array.from({ length: columns - rowItems.length }).map(
                  (_, i) => (
                    <div key={`empty-${i}`} style={{ flex: "1 1 0" }} />
                  ),
                )}
              </div>
            );
          })}
        </div>
      )}
    </motion.div>
  );
}
