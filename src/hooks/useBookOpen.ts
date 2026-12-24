import { decodeOffset } from '@/lib/readingPlace';
import { useState, useCallback, useRef } from 'react';
import { api, isAndroid, type ReadingProgress } from '@/lib/tauri';
import { useUIStore } from '@/store/uiStore';
import { useReaderStore, type ResumeTarget } from '@/store/readerStore';
import { useReaderUIStore } from '@/store/premiumReaderStore';
import { useToastStore } from '@/store/toastStore';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import type { ConvertOrOpenBook } from '@/components/conversion/ConvertOrOpenDialog';

/** Local formats worth offering EPUB conversion for (manga/comics excluded). */
const CONVERTIBLE_FORMATS = new Set(['pdf', 'mobi', 'azw', 'azw3', 'docx', 'fb2', 'txt', 'html', 'htm', 'md', 'markdown']);

/**
 * Small floor to ignore untouched books.
 * Anything above this counts as a real reading session.
 */
const MIN_RESUME_PROGRESS_PCT = 0.01;



function deriveResumeTarget(bookId: number, progress: ReadingProgress): ResumeTarget | null {
  let chapterIndex: number | null = null;
  let scrollRatio = 0;

  const cfi = progress.cfiLocation;
  if (cfi?.startsWith('epubcfi(') && cfi.endsWith(')')) {
    const inner = cfi.slice(8, -1);
    const parts = inner.split('!/');
    if (parts.length === 2) {
      const pathParts = parts[0].split('/').filter(Boolean);
      if (pathParts.length >= 2) {
        const idx = parseInt(pathParts[1], 10);
        if (!Number.isNaN(idx) && idx >= 0) {
          chapterIndex = idx;
        }
      }

      const scrollMatch = parts[1].match(/^scroll\/([0-9.]+)/);
      if (scrollMatch) {
        const ratio = parseFloat(scrollMatch[1]);
        if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
          scrollRatio = ratio;
        }
      }
    }
  }

  const loc = progress.currentLocation;
  if (loc.startsWith('chapter_')) {
    const [chapterPart, scrollPart] = loc.split(':');
    if (chapterIndex === null) {
      const idx = parseInt(chapterPart.replace('chapter_', ''), 10);
      if (!Number.isNaN(idx) && idx >= 0) {
        chapterIndex = idx;
      }
    }
    if (scrollPart?.startsWith('scroll_')) {
      const ratio = parseFloat(scrollPart.replace('scroll_', ''));
      if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
        scrollRatio = ratio;
      }
    }
  }

  if (chapterIndex === null) return null;

  return {
    bookId,
    chapterIndex,
    scrollRatio,
    textOffset: decodeOffset(loc, chapterIndex),
  };
}

function deriveAnnotationTarget(bookId: number, location?: string): ResumeTarget | null {
  if (!location) return null;

  let chapterIndex: number | null = null;
  const epubCfi = location.match(/epubcfi\(\/\d+\/(\d+)\b/i);
  const simpleCfi = location.match(/epubcfi\(\/(\d+)\b/i);
  const chapter = location.match(/(?:^|[\\w-]*chapter[_:-])(\d+)/i);
  const rawIndex = epubCfi?.[1] ?? simpleCfi?.[1] ?? chapter?.[1];
  if (rawIndex !== undefined) {
    const parsed = Number.parseInt(rawIndex, 10);
    if (Number.isFinite(parsed) && parsed >= 0) chapterIndex = parsed;
  }

  if (chapterIndex === null) return null;

  let scrollRatio = 0;
  const scroll = location.match(/(?:scroll[_/])([0-9.]+)/i);
  if (scroll) {
    const parsed = Number.parseFloat(scroll[1]);
    if (Number.isFinite(parsed)) scrollRatio = Math.max(0, Math.min(1, parsed));
  }

  return { bookId, chapterIndex, scrollRatio };
}

function hasMeaningfulProgress(progress: ReadingProgress): boolean {
  if (progress.progressPercent > MIN_RESUME_PROGRESS_PCT) return true;

  if (typeof progress.currentPage === 'number' && progress.currentPage > 1) return true;

  const cfi = progress.cfiLocation;
  if (cfi?.startsWith('epubcfi(') && cfi.includes('!/scroll/')) {
    const scrollMatch = cfi.match(/!\/scroll\/([0-9.]+)/);
    if (scrollMatch) {
      const ratio = parseFloat(scrollMatch[1]);
      if (!Number.isNaN(ratio) && ratio > 0.001) return true;
    }

    const inner = cfi.slice(8, -1);
    const parts = inner.split('!/');
    if (parts.length === 2) {
      const pathParts = parts[0].split('/').filter(Boolean);
      if (pathParts.length >= 2) {
        const idx = parseInt(pathParts[1], 10);
        if (!Number.isNaN(idx) && idx > 0) return true;
      }
    }
  }

  const loc = progress.currentLocation;
  if (loc.startsWith('chapter_')) {
    const [chapterPart, scrollPart] = loc.split(':');
    const idx = parseInt(chapterPart.replace('chapter_', ''), 10);
    if (!Number.isNaN(idx) && idx > 0) return true;
    if (scrollPart?.startsWith('scroll_')) {
      const ratio = parseFloat(scrollPart.replace('scroll_', ''));
      if (!Number.isNaN(ratio) && ratio > 0.001) return true;
    }
  }

  return false;
}

/** Saved progress snapshot used for the resume dialog. */
interface PendingResume {
  bookId: number;
  bookTitle: string;
  bookAuthor?: string;
  coverPath?: string;
  filePath: string;
  format: string;
  progress: ReadingProgress;
}

export function useBookOpen() {
  const openBook = useReaderStore(s => s.openBook);
  const setExplicitResumeTarget = useReaderStore(s => s.setExplicitResumeTarget);
  const setPendingAnnotationId = useReaderUIStore(s => s.setPendingAnnotationId);

  // ── Resume-reading prompt state ─────────────────────────────────────────
  const [showResumeDialog, setShowResumeDialog] = useState(false);
  const [pendingResume, setPendingResume] = useState<PendingResume | null>(null);
  // Convert-or-open choice for non-EPUB local formats.
  const [convertChoice, setConvertChoice] = useState<{ book: ConvertOrOpenBook; openNative: () => void } | null>(null);
  const nativeOpenedRef = useRef<Set<number>>(new Set());

  // ── Internal helpers ────────────────────────────────────────────────────

  /** Build a human-readable location label from reading progress. */
  const buildLocationLabel = (progress: ReadingProgress): string => {
    // Try to extract chapter index from location or CFI
    const cfi = progress.cfiLocation;
    if (cfi?.startsWith('epubcfi(') && cfi.endsWith(')')) {
      const inner = cfi.slice(8, -1);
      const parts = inner.split('!/');
      if (parts.length === 2) {
        const pathParts = parts[0].split('/').filter(Boolean);
        if (pathParts.length >= 2) {
          const idx = parseInt(pathParts[1], 10);
          if (!Number.isNaN(idx)) {
            return `Chapter ${idx + 1}`;
          }
        }
      }
    }

    const loc = progress.currentLocation;
    if (loc.startsWith('chapter_')) {
      const idx = parseInt(loc.replace('chapter_', ''), 10);
      if (!Number.isNaN(idx)) return `Chapter ${idx + 1}`;
    }

    if (progress.currentPage) {
      return `Page ${progress.currentPage}`;
    }

    return `${Math.round(progress.progressPercent)}% in`;
  };


  /**
   * Open a book — every format opens NATIVELY (no auto-conversion; conversion
   * is only ever triggered explicitly via the "Convert to EPUB" menu action).
   * For EPUB books with existing progress, prompts the user to resume or restart.
   * Returns the bookId for selection tracking in the caller.
   */
  const handleOpenBook = useCallback(async (
    bookId: number,
    location?: string,
    annotationId?: number,
  ): Promise<number | null> => {
    logger.debug('[useBookOpen] Opening book:', bookId, location, annotationId);
    try {
      // Carry annotation/history target through book-open. Previously Android's
      // global annotation view passed location, but this boundary discarded it.
      const directTarget = deriveAnnotationTarget(bookId, location);
      setExplicitResumeTarget(directTarget);
      setPendingAnnotationId(annotationId ?? null);

      const book = await api.getBook(bookId);
      const filePath = await api.getBookFilePath(bookId);
      const format = book.file_format.toLowerCase();

      if (format === 'online-manga') {
        const { useOnlineMangaBrowseStore } = await import('@/store/onlineMangaBrowseStore');
        const [protocol, rest] = filePath.split('://');
        if (protocol === 'online-manga' && rest) {
            const firstSlashIndex = rest.indexOf('/');
            const sourceId = firstSlashIndex !== -1 ? rest.substring(0, firstSlashIndex) : rest;
            const contentId = firstSlashIndex !== -1 ? rest.substring(firstSlashIndex + 1) : '';

            if (sourceId === 'mangadex') {
              // MangaDex path — handled by the MangaDex hook
              useOnlineMangaBrowseStore.getState().setSelectedManga({
                id: contentId,
                title: book.title,
                description: book.notes || '',
                coverUrl: book.cover_path,
              });
            } else {
              // Plugin source path (MangaFire, etc.) — handled by the plugin API
              useOnlineMangaBrowseStore.getState().setSelectedPluginManga({
                id: contentId,
                title: book.title,
                summary: book.notes || '',
                description: book.notes || '',
                cover_url: book.cover_path,
                coverUrl: book.cover_path,
                // Store sourceId in extra so OnlineMangaView picks the right plugin
                extra: { librarySourceId: sourceId },
              });
            }

            // Navigate directly to the online-manga detail view
            useUIStore.getState().setCurrentView('online-manga');
            return bookId;
        }
      }

      // Direct annotation/history jumps bypass resume prompt. Target is already
      // encoded in explicitResumeTarget; pending ID is consumed after DOM marks
      // are applied.
      if (format === 'epub' && (directTarget || annotationId !== undefined)) {
        useReaderStore.getState().setStartFromBeginning(false);
        openBook(bookId, filePath, format);
        return bookId;
      }

      // EPUB: offer resume/restart when there is meaningful saved progress
      if (format === 'epub') {
        try {
          const progress = await api.getReadingProgress(bookId);
          if (progress && hasMeaningfulProgress(progress)) {
            if (isAndroid) {
              // On Android, skip the resume dialog (touch events don't work
              // reliably with Radix portals in WebView) and auto-resume directly.
              useReaderStore.getState().setStartFromBeginning(false);
              setExplicitResumeTarget(deriveResumeTarget(bookId, progress));
              openBook(bookId, filePath, format);
              return bookId;
            }
            // Desktop/web: Show resume dialog for user to choose
            const bookAuthor = book.authors && book.authors.length > 0
              ? book.authors.map(a => a.name).join(', ')
              : (book as unknown as { author?: string }).author || undefined;
            setPendingResume({
              bookId,
              bookTitle: book.title,
              bookAuthor,
              coverPath: book.cover_path || undefined,
              filePath,
              format,
              progress,
            });
            setShowResumeDialog(true);
            return bookId;
          }
        } catch {
          // Silently ignore — just open normally
        }
      }

      // Non-EPUB local formats: offer "Convert to EPUB / Open as-is" once per
      // book per session (the user's choice is remembered in nativeOpenedRef).
      // On Android the dialog renders a plain fixed overlay (no Radix portal)
      // so touch events stay reliable — see ConvertOrOpenDialog.
      if (CONVERTIBLE_FORMATS.has(format) && !nativeOpenedRef.current.has(bookId)) {
        setConvertChoice({
          book: { id: bookId, title: book.title, format: book.file_format },
          openNative: () => {
            nativeOpenedRef.current.add(bookId);
            useReaderStore.getState().setStartFromBeginning(false);
            setExplicitResumeTarget(null);
            openBook(bookId, filePath, book.file_format);
          },
        });
        return bookId;
      }

      // Every format opens natively — the backend returns the original file.
      useReaderStore.getState().setStartFromBeginning(false);
      setExplicitResumeTarget(null);
      openBook(bookId, filePath, book.file_format);
      return bookId;
    } catch (error) {
      logger.error('[useBookOpen] Failed to open book:', error);
      useToastStore.getState().addToast({
        title: 'Failed to open book',
        description: getErrorMessage(error),
        variant: 'error',
      });
      return null;
    }
  }, [openBook, setExplicitResumeTarget, setPendingAnnotationId]);

  // ── Resume dialog handlers ──────────────────────────────────────────────

  /** User chose "Continue reading" — open at saved position (normal auto-resume). */
  const handleResume = useCallback(() => {
    if (!pendingResume) return;
    const { bookId, filePath, format } = pendingResume;
    // Ensure startFromBeginning is cleared so the reader auto-resumes saved progress
    useReaderStore.getState().setStartFromBeginning(false);
    setExplicitResumeTarget(deriveResumeTarget(bookId, pendingResume.progress));
    openBook(bookId, filePath, format);
    setShowResumeDialog(false);
    setPendingResume(null);
  }, [pendingResume, openBook, setExplicitResumeTarget]);

  /** User chose "Start from the beginning" — set the flag then open the book. */
  const handleStartOver = useCallback(() => {
    if (!pendingResume) return;
    const { bookId, filePath, format } = pendingResume;
    // Set flag BEFORE openBook so PremiumEpubReader can read it on mount
    useReaderStore.getState().setStartFromBeginning(true);
    setExplicitResumeTarget(null);
    openBook(bookId, filePath, format);
    setShowResumeDialog(false);
    setPendingResume(null);
  }, [pendingResume, openBook, setExplicitResumeTarget]);

  const handleResumeDialogOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setShowResumeDialog(false);
      setPendingResume(null);
    }
  }, []);

  return {
    // Actions
    handleOpenBook,

    // Convert-or-open dialog (non-EPUB local formats)
    convertChoice,
    closeConvertChoice: () => setConvertChoice(null),

    // Resume-reading dialog
    showResumeDialog,
    pendingResume,
    buildLocationLabel,
    handleResume,
    handleStartOver,
    handleResumeDialogOpenChange,
  };
}
