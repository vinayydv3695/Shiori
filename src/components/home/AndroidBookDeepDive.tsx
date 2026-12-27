import { createPortal } from 'react-dom';
import { formatNotePreview } from '@/lib/highlightAnnotations';
import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Heart,
  BookOpen,
  Star,
  Headphones,
  ChevronDown,
  RefreshCw,
  StickyNote,
} from 'lucide-react';
import type { Book, ReadingProgress, Annotation } from '@/lib/tauri';
import { api } from '@/lib/tauri';
import { useLibraryStore } from '@/store/libraryStore';
import { convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { proxyExternalCover, cn, formatFileSize } from '@/lib/utils';

function getCoverUrl(path: string | null | undefined): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return proxyExternalCover(path);
  }
  return convertFileSrc(path.replace(/\\/g, '/'));
}

function cleanSynopsis(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<br\s*[\/]?>/gi, '\n')
    .replace(/<p\s*[\/]?>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

export interface AndroidBookDeepDiveProps {
  book: Book;
  progress?: ReadingProgress;
  onClose: () => void;
  onRead: (book: Book) => void;
  onListen?: (book: Book) => void;
}

export function AndroidBookDeepDive({
  book: initialBook,
  progress: initialProgress,
  onClose,
  onRead,
  onListen,
}: AndroidBookDeepDiveProps) {
  const favoriteBookIds = useLibraryStore((s) => s.favoriteBookIds);
  const toggleFavorite = useLibraryStore((s) => s.toggleFavorite);

  const [book, setBook] = useState<Book>(initialBook);
  const [progress, setProgress] = useState<ReadingProgress | undefined>(initialProgress);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [isEnriching, setIsEnriching] = useState<boolean>(false);
  const [lookupMessage, setLookupMessage] = useState('');
  useEffect(() => {
    if (!isEnriching) return;
    const timer = window.setTimeout(() => {
      setIsEnriching(false);
      setLookupMessage('Still waiting for book details. Try again later.');
    }, 45000);
    return () => window.clearTimeout(timer);
  }, [isEnriching]);

  const [isExpanded, setIsExpanded] = useState<boolean>(false);

  const isFav = book.id ? favoriteBookIds.has(book.id) : false;

  // Dynamically load fresh metadata, progress, and user notes from DB
  useEffect(() => {
    if (!initialBook.id) return;
    const bookId = initialBook.id;
    let canceled = false;

    // 1. Fetch full book from API
    api.getBook(bookId)
      .then((fullBook) => {
        if (!canceled && fullBook) {
          setBook(fullBook);
        }
      })
      .catch(() => {});

    // 2. Fetch fresh reading progress
    api.getReadingProgress(bookId)
      .then((prog) => {
        if (!canceled && prog) {
          setProgress(prog);
        }
      })
      .catch(() => {});

    // 3. Fetch user annotations/notes
    api.getAnnotations(bookId)
      .then((annots) => {
        if (!canceled && Array.isArray(annots)) {
          setAnnotations(annots);
        }
      })
      .catch(() => {});

    // 4. Listen for metadata updates from enrichment
    let unlisten: (() => void) | undefined;
    listen<{ bookId: number; status: string }>('metadata-update', (event) => {
      if (!canceled && event.payload.bookId === bookId) {
        if (event.payload.status === 'loading') {
          setIsEnriching(true);
        } else if (event.payload.status === 'success' || event.payload.status === 'not_found' || event.payload.status === 'error') {
          setIsEnriching(false);
          setLookupMessage(event.payload.status === 'error' ? 'Couldn’t refresh book details.'
            : event.payload.status === 'not_found' ? 'No matching book found.' : '');
          api.getBook(bookId).then((updated) => {
            if (!canceled && updated) setBook(updated);
          }).catch(() => {});
        }
      }
    }).then((fn) => {
      if (canceled) fn();
      else unlisten = fn;
    });

    return () => {
      canceled = true;
      if (unlisten) unlisten();
    };
  }, [initialBook.id]);

  const handleToggleFav = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!book.id) return;
    toggleFavorite(book.id);
    await api.toggleBookFavorite(book.id).catch(() => {});
  };

  const handleEnrich = async () => {
    if (!book.id || isEnriching) return;
    setIsEnriching(true);
    try {
      setLookupMessage('');
      if (!await api.enrichBookMetadata(book.id)) {
        setIsEnriching(false);
        setLookupMessage('Couldn’t start the lookup.');
      }
    } catch {
      setLookupMessage('Couldn’t refresh book details.');
      setIsEnriching(false);
    }
  };

  const coverUrl = getCoverUrl(book.cover_path);
  const authorName = book.authors?.map((a) => a.name).join(', ') || 'Unknown Author';
  const synopsis = cleanSynopsis(book.notes || (book as any).summary);

  const percent = Math.max(0, Math.min(100, Math.round(progress?.progressPercent ?? 0)));
  const details = [
    ['Publisher', book.publisher],
    ['Published', book.pubdate?.match(/\b\d{4}\b/)?.[0]],
    ['Language', book.language?.toUpperCase()],
    ['File size', book.file_size ? formatFileSize(book.file_size) : null],
    ['Tags', book.tags?.map(tag => tag.name).join(', ')],
  ].filter(([, value]) => value);

  // Estimated reading time computed ONLY when real page_count is present
  const estReadingTime = (book.page_count && book.page_count > 0) ? (() => {
    const totalMinutes = Math.round(book.page_count * 1.5);
    const hrs = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  })() : null;

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      className="fixed inset-0 z-[100] bg-background text-foreground flex flex-col select-none overflow-hidden"
    >
      {/* Scrollable details body */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain no-scrollbar pb-5">
        <div className="relative flex justify-center bg-gradient-to-b from-secondary/60 to-transparent pt-6 pb-5">
          {coverUrl ? (
            <img src={coverUrl} alt="" className="h-[clamp(160px,29dvh,260px)] max-w-[52%] rounded-lg object-contain shadow-[0_10px_22px_-6px_rgba(0,0,0,.4)]" />
          ) : (
            <div className="grid h-36 w-24 place-items-center rounded-lg bg-secondary shadow-md">
              <BookOpen className="size-9 text-muted-foreground" />
            </div>
          )}
          {/* Top Floating Navigation Header */}
          <div
            className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-4 pt-3"
          >
            <button
              type="button"
              onClick={onClose}
              className="w-11 h-11 rounded-full flex items-center justify-center bg-card text-foreground border border-border/60 active:scale-90 transition-all shadow-md cursor-pointer"
              aria-label="Back to collection"
            >
              <ArrowLeft className="w-5 h-5 stroke-[2.2]" />
            </button>

            <button
              type="button"
              onClick={handleToggleFav}
              className="w-11 h-11 rounded-full flex items-center justify-center bg-card text-foreground border border-border/60 active:scale-90 transition-all shadow-md cursor-pointer"
              aria-label={isFav ? 'Remove from favorites' : 'Add to favorites'}
            >
              <Heart className={cn('w-5 h-5 transition-colors', isFav ? 'fill-rose-500 text-rose-500' : 'text-foreground')} />
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-xl px-5 [overflow-wrap:anywhere]">
          <header className="text-center">
            {book.series && <p className="mb-1 text-xs font-medium text-muted-foreground">
              {book.series}{book.series_index != null && ` · Vol. ${book.series_index}`}
            </p>}
            <h1 className="text-balance text-[25px] font-semibold leading-tight tracking-tight">{book.title}</h1>
            <p className="mt-1.5 text-base text-muted-foreground">{authorName}</p>
          </header>

          <dl className="my-5 flex divide-x divide-border/60 rounded-3xl border border-border/50 bg-card py-4 text-center">
            {[
              ['Format', book.file_format?.toUpperCase()],
              ['Pages', book.page_count || null],
              ['Est. time', estReadingTime],
              ['Rating', book.rating && book.rating > 0 ? (book.rating > 5 ? book.rating / 2 : book.rating).toFixed(1) : null],
            ].map(([label, value]) => value ? (
              <div key={label} className="flex min-w-0 flex-1 flex-col-reverse justify-end gap-1 px-1">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="flex items-center justify-center gap-1 text-sm font-semibold tabular-nums">
                  {label === 'Rating' && <Star aria-hidden className="size-3.5 fill-amber-400 text-amber-400" />}
                  {value}
                </dd>
              </div>
            ) : null)}
          </dl>

          <section aria-label="About this book">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold tracking-tight">About this book</h2>
              {book.id != null && <button type="button" onClick={handleEnrich} disabled={isEnriching}
                aria-label={synopsis ? 'Refresh book details' : 'Fetch book details'}
                className="flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-secondary px-4 text-sm font-medium text-secondary-foreground active:opacity-75">
                <RefreshCw className={cn('size-4', isEnriching && 'motion-safe:animate-spin')} />
                {isEnriching ? 'Looking up…' : synopsis ? 'Refresh' : 'Fetch info'}
              </button>}
            </div>
            {synopsis && <p className={cn('mt-2 whitespace-pre-line text-[15px] leading-relaxed text-foreground/85',
              synopsis.length > 160 && !isExpanded && 'line-clamp-4')}>{synopsis}</p>}
            {synopsis.length > 160 && <button type="button" onClick={() => setIsExpanded(!isExpanded)}
              aria-expanded={isExpanded} className="flex min-h-11 items-center gap-1 text-sm font-medium">
              {isExpanded ? 'Show less' : 'Read more'}<ChevronDown className={cn('size-4', isExpanded && 'rotate-180')} />
            </button>}
            <p role="status" className="mt-2 text-sm leading-relaxed text-muted-foreground empty:hidden">
              {isEnriching ? 'Searching online for book details…' : lookupMessage || (!synopsis && 'No synopsis available yet.')}
            </p>
          </section>

          {details.length > 0 && <details open={!synopsis} className="group mt-5 border-y border-border/60">
            <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between text-base font-medium">
              Book details <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
            </summary>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 pb-4 text-sm">
              {details.map(([label, value]) => <React.Fragment key={label}>
                <dt className="text-muted-foreground">{label}</dt><dd className="text-right">{value}</dd>
              </React.Fragment>)}
            </dl>
          </details>}

          {/* ── 6. USER ANNOTATIONS / NOTES PREVIEW (IF ANY) ── */}
          {annotations.length > 0 && (
            <div className="mt-4 p-3.5 rounded-2xl bg-card/80 border border-primary/20">
              <div className="flex items-center justify-between text-xs font-bold text-primary mb-2">
                <span className="flex items-center gap-1.5">
                  <StickyNote className="w-3.5 h-3.5 text-primary" />
                  My Notes & Highlights ({annotations.length})
                </span>
              </div>
              <div className="space-y-1.5">
                {annotations.slice(0, 2).map((a, idx) => (
                  <div key={a.id || idx} className="text-xs text-foreground/85 bg-background/60 p-2.5 rounded-xl border border-border/40">
                    {a.selectedText && (
                      <p className="italic text-foreground/75 line-clamp-2">
                        "{a.selectedText}"
                      </p>
                    )}
                    {a.noteContent && (
                      <p className="mt-1 font-semibold text-primary/90 line-clamp-2">
                        {formatNotePreview(a.noteContent)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── 7. READING ACTIONS ── */}
      <div
        className="shrink-0 rounded-t-3xl px-5 sm:px-6 pb-6 pt-3 bg-card border-t border-border/60 shadow-[0_-4px_20px_rgba(0,0,0,.06)]"
        style={{ paddingBottom: 'max(18px, env(safe-area-inset-bottom, 18px))' }}
      >
        {percent > 0 && <div className="mx-auto mb-3 flex max-w-xl items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10">
            <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
          <span className="text-xs font-medium tabular-nums">{percent}% read</span>
        </div>}
        <div className="mx-auto flex max-w-xl items-center gap-3">
        {/* Headphone Audio / TTS Button */}
        <button
          type="button"
          onClick={() => {
            if (onListen) onListen(book);
            else onRead(book);
          }}
          className="w-14 h-14 rounded-full bg-card/90 dark:bg-card/75 border border-border/70 hover:bg-card flex items-center justify-center text-foreground active:scale-90 transition-all shadow-md shrink-0 cursor-pointer"
          aria-label="Listen with Audio / TTS"
        >
          <Headphones className="w-5 h-5 stroke-[2.2]" />
        </button>

        {/* Main "Read Book" CTA Button */}
        <button
          type="button"
          onClick={() => onRead(book)}
          className="flex-1 h-14 rounded-full bg-primary text-primary-foreground font-semibold text-base flex items-center justify-center gap-2.5 shadow-sm active:scale-98 transition-all cursor-pointer"
        >
          <BookOpen className="w-5 h-5 stroke-[1.8]" />
          <span>
            {percent > 0 ? 'Continue reading' : 'Read book'}
          </span>
        </button>
        </div>
      </div>
    </motion.div>,
    document.body
  );
}
