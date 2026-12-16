import { useCallback, useEffect, useMemo } from 'react';
import { useUIStore } from '@/store/uiStore';
import { useOnlineMangaReaderStore } from '@/store/onlineMangaReaderStore';
import { MangaReader } from '@/components/manga/MangaReader';
import type { OnlineSourceConfig } from '@/store/mangaReaderStore';
import { syncReaderStatusBar, restoreAppStatusBar } from '@/lib/statusBarTheme';
import '@/styles/manga-reader.css';

/**
 * Bridge component that connects the old onlineMangaReaderStore to the unified MangaReader.
 * This allows the existing OnlineMangaView to work with the new unified reader.
 */
export function OnlineMangaReader() {
  const setCurrentView = useUIStore((s) => s.setCurrentView);
  const sourceId = useOnlineMangaReaderStore((s) => s.sourceId);
  const contentId = useOnlineMangaReaderStore((s) => s.contentId);
  const contentTitle = useOnlineMangaReaderStore((s) => s.contentTitle);
  const chapterId = useOnlineMangaReaderStore((s) => s.chapterId);
  const chapters = useOnlineMangaReaderStore((s) => s.chapters);
  const pages = useOnlineMangaReaderStore((s) => s.pages);
  const isLoading = useOnlineMangaReaderStore((s) => s.isLoading);
  const error = useOnlineMangaReaderStore((s) => s.error);
  const reset = useOnlineMangaReaderStore((s) => s.reset);
  const setChapter = useOnlineMangaReaderStore((s) => s.setChapter);
  const loadChapterPages = useOnlineMangaReaderStore((s) => s.loadChapterPages);
  
  // Derive ready state from loading and pages - no effect needed
  const isReady = pages.length > 0 && !isLoading;

  const handleClose = useCallback(() => {
    reset();
    setCurrentView('online-manga');
  }, [reset, setCurrentView]);

  const handleRetry = useCallback(() => {
    if (!sourceId || !contentId || !chapterId) return;
    void loadChapterPages(sourceId, contentId, chapterId);
  }, [chapterId, contentId, loadChapterPages, sourceId]);

  const handleChapterChange = useCallback(async (nextChapterId: string) => {
    await setChapter(nextChapterId);
    const state = useOnlineMangaReaderStore.getState();
    const nextChapter = state.chapters.find((c) => c.id === nextChapterId);

    return {
      pageUrls: state.pages.map((p) => p.url),
      chapterTitle: nextChapter?.title || `Chapter ${nextChapter?.number ?? ''}`,
    };
  }, [setChapter]);

  // Build the source config for the unified reader
  const sourceConfig = useMemo((): OnlineSourceConfig | null => {
    if (!sourceId || !contentId || !chapterId || pages.length === 0) {
      return null;
    }

    const currentChapter = chapters.find(c => c.id === chapterId);
    
    return {
      sourceId,
      contentId,
      contentTitle,
      chapterId,
      chapterTitle: currentChapter?.title || `Chapter ${currentChapter?.number ?? ''}`,
      chapters,
      pageUrls: pages.map(p => p.url),
    };
  }, [sourceId, contentId, contentTitle, chapterId, chapters, pages]);

  // The fixed-dark loading/no-chapter screens use data-manga-theme="dark"
  // (canvas #000000). Sync the Android system bars to match while they're
  // shown; while the MangaReader child is visible it owns the sync itself.
  const isReaderVisible = Boolean(sourceConfig);
  useEffect(() => {
    if (isReaderVisible) return;
    syncReaderStatusBar('black');
    return () => {
      if (!isReaderVisible) restoreAppStatusBar();
    };
  }, [isReaderVisible]);

  const handleNextChapter = useCallback(() => {
    if (!sourceConfig) return;
    const currentIndex = chapters.findIndex(c => c.id === chapterId);
    if (currentIndex === -1) return;
    
    const isDescending = chapters.length >= 2 && (chapters[0].number ?? 0) > (chapters[chapters.length - 1].number ?? 0);
    const nextIndex = isDescending ? currentIndex - 1 : currentIndex + 1;
    
    if (nextIndex >= 0 && nextIndex < chapters.length) {
      handleChapterChange(chapters[nextIndex].id).catch(console.error);
    }
  }, [chapters, chapterId, handleChapterChange, sourceConfig]);

  // Show loading while waiting for pages
  if (!sourceId || !contentId || !chapterId) {
    return (
      <div className="manga-reader" data-manga-theme="dark">
        <div className="manga-loading-screen">
          <span className="manga-loading-text">No chapter selected</span>
          <button type="button" className="manga-btn-done" onClick={handleClose}>Back</button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="manga-reader" data-manga-theme="dark">
        <div className="manga-loading-screen" role="alert">
          <span className="manga-loading-text">{error}</span>
          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
            <button type="button" className="manga-btn-done" onClick={handleRetry}>Retry</button>
            <button type="button" className="manga-btn-done" onClick={handleClose}>Back</button>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading || !isReady || !sourceConfig) {
    return (
      <div className="manga-reader" data-manga-theme="dark">
        <div className="manga-loading-screen">
          <div className="manga-loading-spinner" />
          <span className="manga-loading-text">Loading chapter…</span>
        </div>
      </div>
    );
  }

  return (
    <MangaReader
      mode="online"
      sourceConfig={sourceConfig}
      onClose={handleClose}
      onChapterChange={handleChapterChange}
      onNextChapter={handleNextChapter}
    />
  );
}
