import { useEffect, useState, useCallback } from 'react';
import { useReaderStore } from '@/store/readerStore';
import { api } from '@/lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import { PremiumEpubReader } from './PremiumEpubReader';
import { PdfReader } from './PdfReader';
import { GenericHtmlReader } from './GenericHtmlReader';
import { MangaReader } from '@/components/manga/MangaReader';
import { AudiobookPlayer } from '@/components/audiobook/AudiobookPlayer';
import { ReaderErrorBoundary, parseReaderError } from './ReaderErrorBoundary';
import { getReaderKind } from './readerRouting';
import { useKeepScreenOn } from '@/hooks/useKeepScreenOn';
import { useToastStore } from '@/store/toastStore';
import { BookSkeletonLoading } from './BookSkeletonLoading';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ReaderFormat } from './ReaderSettings';
import type { ReaderContent } from './readerContent';

interface ReaderLayoutProps {
  bookId: number;
  onClose: () => void;
}

type LoadingStage =
  | 'idle'
  | 'fetching-path'
  | 'detecting-format'
  | 'validating-file'
  | 'loading-metadata'
  | 'complete';

// R2: monotonic request token. Bumped at the start of every load generation
// (book switch, retry, "next in series") so stale in-flight loads can detect
// they were superseded and bail before committing anything to the store.
let loadRequestId = 0;

export function ReaderLayout({ bookId, onClose }: ReaderLayoutProps) {
  // K3-008: Fine-grained selectors — each field subscribed independently so
  // unrelated store changes (annotations, progress, settings, etc.) do NOT
  // re-render the reader shell. Actions are stable references from getState().
  const currentBookPath   = useReaderStore(state => state.currentBookPath);
  const currentBookFormat = useReaderStore(state => state.currentBookFormat);
  const currentContent    = useReaderStore(state => state.currentContent);

  // Stable action references (zustand actions are stable; getState() avoids
  // subscribing the component to the whole store).
  const openBook      = useReaderStore(state => state.openBook);
  const setProgress   = useReaderStore(state => state.setProgress);
  const setAnnotations = useReaderStore(state => state.setAnnotations);
  const closeBook     = useReaderStore(state => state.closeBook);

  const [loadingStage, setLoadingStage] = useState<LoadingStage>('idle');
  const [error, setError] = useState<ReturnType<typeof parseReaderError> | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [isConverting, setIsConverting] = useState(false);

  useEffect(() => {
    let currentStage: LoadingStage = 'idle';
    // R2: this effect run owns one load generation. If a newer run bumps
    // loadRequestId while this one awaits, every set*/openBook below bails so
    // a superseded (racing) load can never snap the reader back or clobber data.
    const requestId = ++loadRequestId;
    const updateStage = (stage: LoadingStage) => {
      currentStage = stage;
      setLoadingStage(stage);
    };

    const loadBookData = async () => {
      try {
        updateStage('fetching-path');
        setError(null);

        // Fetch file path and startup metadata concurrently in a single round-trip
        const [filePath, startupData] = await Promise.all([
          api.openBookForReading(bookId),
          invoke<{
            book: any;
            progress: any;
            annotations: any;
          }>('get_reader_startup_data', { bookId }),
        ]);
        if (requestId !== loadRequestId) return; // superseded — bail before any commit

        if (!filePath) {
          throw new Error('Book file path could not be resolved or file is missing.');
        }

        const ext = filePath.split('.').pop()?.toLowerCase() || '';
        let effectiveFormat = ext;
        if (!['epub', 'pdf', 'cbz', 'cbr', 'zip', 'rar', 'mobi', 'azw', 'azw3', 'fb2', 'txt', 'docx', 'html', 'htm', 'xhtml', 'md', 'markdown', 'mp3', 'm4a', 'm4b', 'ogg', 'flac', 'wav', 'audio', 'audiobook'].includes(effectiveFormat)) {
          try {
            effectiveFormat = (await api.detectBookFormat(filePath)).toLowerCase();
          } catch {
            effectiveFormat = 'epub';
          }
          if (requestId !== loadRequestId) return; // superseded during format detection
        }

        if (!startupData || !startupData.book) {
          throw new Error('Book metadata could not be loaded.');
        }

        const { book, progress, annotations } = startupData;

        const content: ReaderContent = {
          title: book.title,
          author: book.authors?.[0]?.name,
          cover: book.cover_path,
          isbn: book.isbn13 || book.isbn,
          format: effectiveFormat,
        };
        if (effectiveFormat === 'pdf' && typeof book.page_count === 'number') {
          content.pages = book.page_count;
        }

        if (requestId !== loadRequestId) return; // last check before committing the book
        openBook(bookId, filePath, effectiveFormat, content);

        if (requestId !== loadRequestId) return; // protect progress from stale writes
        if (progress) setProgress(progress);

        if (requestId !== loadRequestId) return; // protect annotations from stale writes
        setAnnotations(annotations);

        if (requestId !== loadRequestId) return;
        updateStage('complete');
        logger.debug('[ReaderLayout] ✅ All steps complete!');
      } catch (err) {
        // Superseded loads must not surface their (possibly stale) errors.
        if (requestId !== loadRequestId) return;
        logger.error('[ReaderLayout] ❌ Error at stage:', currentStage, err);
        setError(parseReaderError(err));
        updateStage('idle');
      }
    };

    // 90 s timeout — long enough for very large files
    const timeoutId = setTimeout(() => {
      // The timeout belongs to this load generation; a newer load owns the stage now.
      if (requestId !== loadRequestId) return;
      if (currentStage !== 'complete' && currentStage !== 'idle') {
        setError({
          title: 'Loading Timeout',
          message: 'The book is taking too long to load.',
          suggestions: [
            'Try closing and reopening the book',
            'Restart the application',
            'Check if the file is very large (>200MB)',
          ],
          technicalDetails: `Timeout at stage: ${currentStage}`,
        });
        updateStage('idle');
      }
    }, 90_000);

    loadBookData();

    return () => {
      clearTimeout(timeoutId);
    };
  }, [bookId, retryCount, openBook, setAnnotations, setProgress]);

  const handleClose = () => { closeBook(); onClose(); };
  const handleRetry = () => { setRetryCount(p => p + 1); setError(null); setLoadingStage('idle'); };

  // ── "Convert to EPUB" from the error screen — explicit, non-destructive ──
  const handleConvertToEpub = useCallback(async () => {
    if (isConverting) return;
    setIsConverting(true);
    try {
      const result = await api.convertBook(bookId);
      useToastStore.getState().addToast({
        title: 'Converted to EPUB',
        description: 'The EPUB file is ready. Opening it now.',
        variant: 'success',
        duration: 3000,
      });
      setError(null);
      // Open the freshly converted EPUB directly in the reader.
      useReaderStore.getState().setStartFromBeginning(false);
      openBook(bookId, result.new_path, result.new_format || 'epub');
      setLoadingStage('complete');
    } catch (err) {
      logger.error('[ReaderLayout] Convert to EPUB failed:', err);
      useToastStore.getState().addToast({
        title: 'Conversion failed',
        description: getErrorMessage(err),
        variant: 'error',
      });
    } finally {
      setIsConverting(false);
    }
  }, [bookId, isConverting, openBook]);

  // A1: keep the Android screen awake while reading (setting-driven).
  useKeepScreenOn();

  const handleNextChapter = useCallback(async () => {
    try {
      const nextBook: any = await invoke('get_next_book_in_series', { bookId });
      if (nextBook && nextBook.id) {
        import('@/store/toastStore').then(({ useToastStore }) => {
          useToastStore.getState().addToast({
            title: `Continuing to ${nextBook.title}`,
            variant: 'success',
            duration: 3000,
          });
        });
        // Use the app-wide event to switch the active book in the reader
        window.dispatchEvent(new CustomEvent('open-book', { detail: { bookId: nextBook.id } }));
      } else {
        import('@/store/toastStore').then(({ useToastStore }) => {
          useToastStore.getState().addToast({
            title: 'You have finished the series!',
            variant: 'info',
            duration: 3000,
          });
        });
      }
    } catch (e) {
      logger.error('Failed to get next book in series', e);
    }
  }, [bookId]);

  // ── LOADING VIEW ────────────────────────────────────────────
  if (loadingStage !== 'complete' && loadingStage !== 'idle' && !error) {
    return null;
  }

  // ── ERROR STATE ────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="fixed inset-0 z-50">
        <ReaderErrorBoundary
          error={error}
          onRetry={handleRetry}
          onClose={handleClose}
          onConvert={handleConvertToEpub}
          isConverting={isConverting}
        />
      </div>
    );
  }

  // ── READER ─────────────────────────────────────────────────────────────
  // Unknown formats fall back to the GenericHtmlReader (best-effort) — nothing falls through.
  const readerKind = getReaderKind(currentBookFormat) ?? 'html';
  return (
    <TooltipProvider delayDuration={0}>
      <div className="fixed inset-0 z-50 flex flex-col" style={{ backgroundColor: 'var(--reader-bg)' }}>
        {currentBookPath && readerKind === 'epub' && (
          <PremiumEpubReader bookPath={currentBookPath} bookId={bookId} readerContent={currentContent} onClose={handleClose} />
        )}
        {currentBookPath && readerKind === 'pdf' && (
          <PdfReader bookPath={currentBookPath} bookId={bookId} readerContent={currentContent} onClose={handleClose} />
        )}
        {currentBookPath && readerKind === 'manga' && (
          <MangaReader mode="local" bookId={bookId} bookPath={currentBookPath} onClose={handleClose} onNextChapter={handleNextChapter} />
        )}
        {currentBookPath && readerKind === 'audiobook' && (
          <AudiobookPlayer
            bookId={bookId}
            bookPath={currentBookPath}
            readerContent={currentContent}
            onClose={handleClose}
          />
        )}
        {currentBookPath && readerKind === 'html' && (
          <GenericHtmlReader
            bookPath={currentBookPath}
            bookId={bookId}
            format={currentBookFormat as ReaderFormat}
            readerContent={currentContent}
            onClose={handleClose}
          />
        )}
        {!currentBookPath && (
          <div className="flex items-center justify-center h-full">
            <p style={{ color: 'var(--text-secondary)' }}>No book loaded</p>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
