import { DailyGoal } from './DailyGoal'
import { LibraryMatches } from '@/components/library/LibraryMatches'
import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search,
  X,
  BookOpen,
  Heart,
  ChevronRight,
  Play,
  MoreVertical,
  Info,
  Pencil,
  FolderPlus,
  Layers,
  Trash2,
  Star,
  BookmarkCheck,
  CheckCircle2,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { EditMetadataDialog } from '@/components/library/EditMetadataDialog';
import { ShelfSelectDialog } from '@/components/library/ShelfSelectDialog';
import { DeleteBookDialog } from '@/components/library/DeleteBookDialog';
import { SeriesAssignmentDialog } from '@/components/library/SeriesAssignmentDialog';
import { useUIStore, type DomainView } from '@/store/uiStore';
import { useLibraryStore, EMPTY_FILTERS } from '@/store/libraryStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type { Book, ReadingProgress } from '@/lib/tauri';
import { convertFileSrc } from '@tauri-apps/api/core';
import { proxyExternalCover, cn } from '@/lib/utils';
import type { GroupedItem } from '@/hooks/useGroupedLibrary';
import { AndroidBookDeepDive } from './AndroidBookDeepDive';
import { IconBooks, IconManga } from '@/components/icons/ShioriIcons';

function getCoverUrl(path: string | null | undefined): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return proxyExternalCover(path);
  }
  return convertFileSrc(path.replace(/\\/g, '/'));
}

function getItemAuthor(item: GroupedItem): string {
  if (item.type === 'series') {
    return Array.from(item.data.authors).join(', ') || item.data.books[0]?.authors?.map((a) => a.name).join(', ') || '';
  }
  return item.data.authors?.map((a) => a.name).join(', ') || '';
}

function extractBookFromItem(item: GroupedItem): Book {
  if (item.type === 'series') {
    return item.data.books.find((b) => b.reading_status !== 'completed') || item.data.books[0];
  }
  return item.data;
}

function getBookMeta(book: Book, progress?: ReadingProgress): string {
  if (progress && progress.progressPercent > 0) {
    return `${Math.round(progress.progressPercent)}% completed`;
  }
  if (book.pubdate) {
    const match = book.pubdate.match(/\b(18|19|20)\d{2}\b/);
    if (match) return match[0];
  }
  if (book.page_count && book.page_count > 0) {
    return `${book.page_count} pages`;
  }
  return book.file_format?.toUpperCase() || (book.domain === 'manga_comics' ? 'MANGA' : 'EPUB');
}

export interface AndroidHomePageProps {
  domain: DomainView;
  groupedContinueReading: GroupedItem[];
  groupedRecentlyAdded: GroupedItem[];
  progressMap: Record<number, ReadingProgress>;
  onOpenBook: (book: Book) => void;
  onViewRSS: () => void;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  onOpenAdvancedFilter?: () => void;
  onOpenSettings?: () => void;
  onFilterCollection: (type: 'favorites' | 'reading' | 'completed' | 'on_hold') => void;
  onViewLibrary: () => void;
}

export function AndroidHomePage({
  domain,
  groupedContinueReading,
  groupedRecentlyAdded,
  progressMap,
  onOpenBook,
  onViewRSS,
  searchQuery = '',
  onSearchChange = () => {},
  onOpenAdvancedFilter,
  onOpenSettings,
  onFilterCollection,
  onViewLibrary,
}: AndroidHomePageProps) {
  const setCurrentView = useUIStore((s) => s.setCurrentView);
  const currentDomain = useUIStore((s) => s.currentDomain);
  const setCurrentDomain = useUIStore((s) => s.setCurrentDomain);
  const preferences = usePreferencesStore((s) => s.preferences);
  const preferredContentType = preferences?.preferredContentType || 'both';
  const favoriteBookIds = useLibraryStore((s) => s.favoriteBookIds);

  // Deep dive selected book state
  const [selectedDeepDiveBook, setSelectedDeepDiveBook] = useState<Book | null>(null);

  // Action dialog states
  const [editingBookId, setEditingBookId] = useState<number | null>(null);
  const [shelfBookId, setShelfBookId] = useState<number | null>(null);
  const [seriesBook, setSeriesBook] = useState<Book | null>(null);
  const [deleteBookInfo, setDeleteBookInfo] = useState<{ id: number; title: string } | null>(null);

  // Search overlay toggle
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [localSearch, setLocalSearch] = useState(searchQuery || '');
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (searchQuery !== undefined && searchQuery !== localSearch) {
      setLocalSearch(searchQuery);
    }
  }, [searchQuery]);

  useEffect(() => {
    if (isSearchOpen && searchInputRef.current) {
      searchInputRef.current.focus();
    }
  }, [isSearchOpen]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const query = localSearch.trim();
    if (query) {
      onSearchChange?.(query);
      useLibraryStore.getState().setActiveFilters({
        ...EMPTY_FILTERS,
        textSearch: query,
      });
      void useLibraryStore.getState().loadInitialBooks();
      setCurrentView('library');
    }
  };

  const resumeItems = groupedContinueReading.slice(0, 8);
  const recentItems = groupedRecentlyAdded.slice(0, 6);
  const activeBook = resumeItems.length ? extractBookFromItem(resumeItems[0]) : null;

  const handleOpenDeepDive = (item: GroupedItem) => {
    const book = extractBookFromItem(item);
    setSelectedDeepDiveBook(book);
  };

  return (
    <div className="bg-background text-foreground select-none">
      {/* ── DEEP DIVE MODAL / VIEW ── */}
      <AnimatePresence>
        {selectedDeepDiveBook && (
          <AndroidBookDeepDive
            book={selectedDeepDiveBook}
            progress={selectedDeepDiveBook.id ? progressMap[selectedDeepDiveBook.id] : undefined}
            onClose={() => setSelectedDeepDiveBook(null)}
            onRead={(b) => {
              setSelectedDeepDiveBook(null);
              onOpenBook(b);
            }}
            onListen={(b) => {
              setSelectedDeepDiveBook(null);
              onOpenBook(b);
            }}
          />
        )}
      </AnimatePresence>

      {/* ── 1. HEADER ROW: Tactile Domain Switcher & Action Bar ── */}
      <header
        className="px-5 pt-2 pb-1 flex items-center justify-between gap-3"
      >
        {preferredContentType === 'both' ? (
          <div className="relative grid grid-cols-2 p-1 bg-secondary/80 dark:bg-muted/50 border border-border/60 rounded-full h-11 w-full max-w-[240px] shadow-[inset_0_2px_4px_rgba(0,0,0,0.1),inset_0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_2px_5px_rgba(0,0,0,0.4)] backdrop-blur-md">
            <button
              type="button"
              onClick={() => setCurrentDomain('books')}
              className={cn(
                'relative z-10 flex items-center justify-center gap-1.5 h-full text-xs font-bold rounded-full transition-colors duration-200 cursor-pointer select-none',
                currentDomain === 'books'
                  ? 'text-primary-foreground font-extrabold drop-shadow-[0_1px_1px_rgba(0,0,0,0.2)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {currentDomain === 'books' && (
                <motion.div
                  layoutId="android-home-domain-indicator"
                  className="absolute inset-0 rounded-full bg-primary"
                  transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                />
              )}
              <span className="relative z-10 flex items-center gap-1.5">
                <IconBooks size={14} />
                <span>Books</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setCurrentDomain('manga_comics')}
              className={cn(
                'relative z-10 flex items-center justify-center gap-1.5 h-full text-xs font-bold rounded-full transition-colors duration-200 cursor-pointer select-none',
                currentDomain === 'manga_comics'
                  ? 'text-primary-foreground font-extrabold drop-shadow-[0_1px_1px_rgba(0,0,0,0.2)]'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {currentDomain === 'manga_comics' && (
                <motion.div
                  layoutId="android-home-domain-indicator"
                  className="absolute inset-0 rounded-full bg-primary"
                  transition={{ type: 'spring', stiffness: 480, damping: 36 }}
                />
              )}
              <span className="relative z-10 flex items-center gap-1.5 whitespace-nowrap">
                <IconManga size={14} />
                <span>Manga</span>
              </span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-secondary/80 dark:bg-muted/50 border border-border/60 text-xs font-extrabold text-foreground shadow-2xs backdrop-blur-md">
              {preferredContentType === 'manga' ? (
                <>
                  <IconManga size={14} />
                  <span>Manga</span>
                </>
              ) : (
                <>
                  <IconBooks size={14} />
                  <span>Books</span>
                </>
              )}
            </span>
          </div>
        )}

        <div className="flex items-center gap-2 shrink-0">
          {/* Search Toggle Button */}
          <button
            type="button"
            onClick={() => setIsSearchOpen(!isSearchOpen)}
            className={cn(
              'w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer border shadow-2xs active:scale-95',
              isSearchOpen
                ? 'bg-primary text-primary-foreground border-primary/30 shadow-xs'
                : 'bg-secondary/80 hover:bg-secondary text-foreground border-border/60 backdrop-blur-md'
            )}
            aria-label="Search Collection"
          >
            <Search className="w-4 h-4 stroke-[2.2]" />
          </button>

          {/* Favorites Shortcut */}
          <button
            type="button"
            onClick={() => onFilterCollection('favorites')}
            className="relative w-11 h-11 rounded-full bg-secondary/80 hover:bg-secondary text-foreground flex items-center justify-center border border-border/60 shadow-2xs active:scale-95 transition-all cursor-pointer backdrop-blur-md"
            aria-label="Favorites" title={favoriteBookIds.size + " favorites"}
          >
            <Heart
              className={cn(
                'w-4 h-4 stroke-[2.2] transition-colors',
                favoriteBookIds.size > 0 && 'text-rose-500 fill-rose-500/20'
              )}
            />
          </button>
        </div>
      </header>

      {/* Expandable Search Input */}
      <AnimatePresence>
        {isSearchOpen && (
          <motion.form
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            onSubmit={handleSearchSubmit}
            className="px-5 overflow-hidden mb-2 pt-1"
          >
            <div className="relative flex items-center">
              <Search className="absolute left-3.5 text-muted-foreground w-4 h-4 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                placeholder="Books, authors, shelves, notes…"
                className="w-full h-11 pl-10 pr-10 rounded-2xl bg-card border border-border/60 text-sm font-medium text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2 focus:ring-primary/30 shadow-xs"
              />
              {localSearch && (
                <button
                  type="button"
                  onClick={() => setLocalSearch('')}
                  className="absolute right-3 text-muted-foreground hover:text-foreground p-1 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <LibraryMatches inline value={localSearch} dismiss={() => { setLocalSearch(''); setIsSearchOpen(false) }} />
          </motion.form>
        )}
      </AnimatePresence>

      <div className="mx-5 mt-3 px-4 py-1 rounded-3xl bg-card border border-border/50"><DailyGoal /></div>
      <section className="mt-5">
        <div className="px-5 mb-1 flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Continue Reading
          </h2>
          <button
            type="button"
            onClick={() => onFilterCollection('reading')}
            className="min-h-11 px-1 text-sm font-medium text-primary hover:text-foreground cursor-pointer transition-colors"
          >
            See All
          </button>
        </div>

        {resumeItems.length > 0 ? (
          <div className="flex items-center gap-3.5 px-5 overflow-x-auto no-scrollbar scrollbar-none [&::-webkit-scrollbar]:hidden pb-2 pt-1">
            {resumeItems.map((item) => {
              const book = extractBookFromItem(item);
              const coverUrl = getCoverUrl(book.cover_path);
              const progress = book.id ? progressMap[book.id] : undefined;
              return (
                <div key={book.id || book.uuid} className="w-[clamp(128px,39vw,166px)] shrink-0">
                  <div className="relative">
                    <button type="button" aria-label={`View ${book.title}`} onClick={() => handleOpenDeepDive(item)}
                      className="relative block w-full aspect-[2/3] rounded-2xl overflow-hidden shadow-[0_2px_4px_rgba(0,0,0,0.16),0_8px_14px_-5px_rgba(0,0,0,0.28)] bg-muted border border-border/40 active:scale-[0.98] transition-transform">
                      {coverUrl ? (
                        <img src={coverUrl} alt="" className="w-full h-full object-cover" decoding="async" />
                      ) : (
                        <span className="flex flex-col items-center gap-3 px-3 text-sm font-medium"><BookOpen />{book.title}</span>
                      )}
                  {/* Bottom progress bar if user has started reading */}
                  {progress && progress.progressPercent > 0 && (
                    <div className="absolute bottom-0 inset-x-0 h-1 bg-black/60 pointer-events-none z-10">
                      <div
                        className="h-full bg-primary"
                        style={{ width: `${Math.min(100, Math.round(progress.progressPercent))}%` }}
                      />
                    </div>
                  )}

                    </button>
                    <button type="button" onClick={() => onOpenBook(book)} aria-label={`Read ${book.title}`}
                      className="absolute bottom-3 right-2 size-11 rounded-full bg-card text-foreground grid place-items-center shadow-md active:scale-95 transition-transform">
                      <Play className="size-4 fill-current ml-0.5" />
                    </button>
                  </div>
                  <button type="button" onClick={() => onOpenBook(book)} className="block w-full text-left pt-2">
                    <span className="block truncate font-semibold text-sm">{book.title}</span>
                    <span className="block mt-0.5 text-xs text-muted-foreground tabular-nums">
                      {progress ? Math.round(progress.progressPercent) + '% read' : 'Start reading'}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-5 py-6 mx-5 rounded-2xl bg-card/60 border border-border/60 text-center">
            <BookOpen className="w-8 h-8 text-muted-foreground/40 mx-auto mb-2" />
            <p className="text-xs text-muted-foreground">Start a book to pick it up here.</p>
          </div>
        )}
      </section>


      <section className="mt-5">
        <div className="px-5 mb-1 flex items-center justify-between">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Recently Added
          </h2>
          <button
            type="button"
            onClick={onViewLibrary}
            className="min-h-11 px-1 text-sm font-medium text-primary hover:text-foreground cursor-pointer transition-colors"
          >
            See All
          </button>
        </div>

        {recentItems.length > 0 ? (
          <div className="mx-4 flex flex-col">
            {recentItems.map((item) => {
              const book = extractBookFromItem(item);
              const coverUrl = getCoverUrl(book.cover_path);
              const author = getItemAuthor(item);
              const progress = book.id ? progressMap[book.id] : undefined;
              const meta = getBookMeta(book, progress);

              return (
                <div
                  key={book.id || book.uuid}
                  onClick={() => handleOpenDeepDive(item)}
                  className="flex items-center justify-between px-1 py-2.5 rounded-2xl hover:bg-card/70 active:scale-[0.99] transition-all cursor-pointer group"
                >
                  {/* Left Cover Thumbnail */}
                  <div className="relative w-12 h-[72px] rounded-lg overflow-hidden bg-muted/80 shrink-0 border border-border/50 shadow-xs">
                    {coverUrl ? (
                      <img
                        src={coverUrl}
                        alt=""
                        className="w-full h-full object-cover select-none pointer-events-none"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-muted">
                        <BookOpen className="w-5 h-5 text-primary/60" />
                      </div>
                    )}

                    {progress && progress.progressPercent > 0 && (
                      <div className="absolute bottom-0 inset-x-0 h-1 bg-black/60 pointer-events-none">
                        <div
                          className="h-full bg-primary"
                          style={{ width: `${Math.min(100, Math.round(progress.progressPercent))}%` }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Center Info */}
                  <div className="flex-1 min-w-0 ml-3.5 mr-2">
                    <h3 className="text-[15px] font-semibold text-foreground leading-snug line-clamp-2 group-hover:text-primary transition-colors">
                      {book.title}
                    </h3>
                    <p className="text-xs font-medium text-muted-foreground truncate mt-0.5">
                      {author || 'Unknown Author'}
                    </p>
                    <div className="flex items-center gap-2 mt-1 flex-wrap">
                      {/* Format Pill */}
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wider bg-secondary/80 text-foreground/80 border border-border/50">
                        {book.file_format?.toUpperCase() || (book.domain === 'manga_comics' ? 'MANGA' : 'EPUB')}
                      </span>

                      {/* Reading Progress */}
                      {progress && progress.progressPercent > 0 ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
                          <CheckCircle2 className="w-3 h-3 text-primary" />
                          <span>{Math.round(progress.progressPercent)}%</span>
                        </span>
                      ) : null}

                      {/* Real Page Count */}
                      {book.page_count && book.page_count > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground/85">
                          <BookOpen className="w-3 h-3 text-muted-foreground/70" />
                          <span>{book.page_count}p</span>
                        </span>
                      ) : null}

                      {/* Real Rating */}
                      {book.rating && book.rating > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-amber-500">
                          <Star className="w-3 h-3 fill-amber-500" />
                          <span>{book.rating > 5 ? (book.rating / 2).toFixed(1) : book.rating.toFixed(1)}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Right 3-dots Menu Button & Dropdown */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        onClick={(e) => e.stopPropagation()}
                        className="size-11 shrink-0 grid place-items-center rounded-full text-muted-foreground hover:text-foreground active:scale-90 transition-transform cursor-pointer"
                        aria-label={`More actions for ${book.title}`}
                      >
                        <MoreVertical className="w-4 h-4 stroke-[2]" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      sideOffset={4}
                      className="min-w-[195px] rounded-2xl bg-popover border border-border/80 shadow-2xl backdrop-blur-md p-1.5 z-[9999] text-sm animate-in fade-in zoom-in-95 duration-150"
                    >
                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenBook(book);
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-secondary/70 focus:bg-secondary/70 text-foreground font-medium transition-colors select-none"
                      >
                        <BookOpen className="w-4 h-4 text-foreground/85 shrink-0" />
                        <span>Open</span>
                      </DropdownMenuItem>

                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDeepDive(item);
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-secondary/70 focus:bg-secondary/70 text-foreground font-medium transition-colors select-none"
                      >
                        <Info className="w-4 h-4 text-foreground/85 shrink-0" />
                        <span>View Details</span>
                      </DropdownMenuItem>

                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          if (book.id) setEditingBookId(book.id);
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-secondary/70 focus:bg-secondary/70 text-foreground font-medium transition-colors select-none"
                      >
                        <Pencil className="w-4 h-4 text-foreground/85 shrink-0" />
                        <span>Edit Metadata</span>
                      </DropdownMenuItem>

                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          if (book.id) setShelfBookId(book.id);
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-secondary/70 focus:bg-secondary/70 text-foreground font-medium transition-colors select-none"
                      >
                        <FolderPlus className="w-4 h-4 text-foreground/85 shrink-0" />
                        <span>Add to Shelf...</span>
                      </DropdownMenuItem>

                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          setSeriesBook(book);
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-secondary/70 focus:bg-secondary/70 text-foreground font-medium transition-colors select-none"
                      >
                        <Layers className="w-4 h-4 text-foreground/85 shrink-0" />
                        <span>Add to Series...</span>
                      </DropdownMenuItem>

                      <DropdownMenuSeparator className="h-px bg-border/50 my-1 mx-1" />

                      <DropdownMenuItem
                        onClick={(e) => {
                          e.stopPropagation();
                          if (book.id) setDeleteBookInfo({ id: book.id, title: book.title });
                        }}
                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer hover:bg-destructive/15 focus:bg-destructive/15 text-destructive font-medium transition-colors select-none"
                      >
                        <Trash2 className="w-4 h-4 text-destructive shrink-0" />
                        <span>Delete</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="px-5 py-4 mx-5 rounded-2xl bg-card/60 border border-border/60 text-center">
            <p className="text-xs text-muted-foreground">New additions will appear here.</p>
          </div>
        )}
      </section>

      {activeBook && (
        <button
          type="button"
          onClick={() => onOpenBook(activeBook)}
          aria-label={`Resume reading ${activeBook.title}`}
          className="mx-5 mt-4 flex w-[calc(100%-2.5rem)] items-center gap-3 rounded-3xl border border-border/60 bg-card p-3 text-left shadow-sm active:bg-secondary"
        >
          <span className="grid h-14 w-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted shadow-sm">
            {activeBook.cover_path
              ? <img src={getCoverUrl(activeBook.cover_path)} alt="" className="size-full object-cover" />
              : <BookOpen className="size-5 text-muted-foreground" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1 text-xs font-medium text-primary">
              <BookmarkCheck className="size-3.5" /> Resume
              {activeBook.id && progressMap[activeBook.id]?.progressPercent > 0
                ? ` · ${Math.round(progressMap[activeBook.id].progressPercent)}%` : null}
            </span>
            <span className="mt-1 block truncate text-sm font-semibold">{activeBook.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{activeBook.authors?.map(a => a.name).join(', ')}</span>
          </span>
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Play className="size-4 fill-current" />
          </span>
        </button>
      )}

      {/* ── ACTION DIALOGS ── */}
      {editingBookId !== null && (
        <EditMetadataDialog
          open={editingBookId !== null}
          onOpenChange={(open) => !open && setEditingBookId(null)}
          bookId={editingBookId}
        />
      )}

      {shelfBookId !== null && (
        <ShelfSelectDialog
          open={shelfBookId !== null}
          onOpenChange={(open) => !open && setShelfBookId(null)}
          bookId={shelfBookId}
        />
      )}

      {seriesBook !== null && (
        <SeriesAssignmentDialog
          open={seriesBook !== null}
          onOpenChange={(open) => !open && setSeriesBook(null)}
          bookId={seriesBook.id!}
          bookTitle={seriesBook.title}
          currentSeries={seriesBook.series}
          onAssigned={() => {
            void useLibraryStore.getState().refreshLibrary();
          }}
        />
      )}

      {deleteBookInfo !== null && (
        <DeleteBookDialog
          open={deleteBookInfo !== null}
          onOpenChange={(open) => !open && setDeleteBookInfo(null)}
          bookIds={[deleteBookInfo.id]}
          bookTitle={deleteBookInfo.title}
        />
      )}
    </div>
  );
}
