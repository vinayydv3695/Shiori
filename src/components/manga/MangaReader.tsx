import { useEffect, useCallback, useRef, useState } from 'react';
import {
    useMangaContentStore,
    useMangaUIStore,
    useMangaSettingsStore,
    type OnlineSourceConfig,
} from '@/store/mangaReaderStore';
import { api, isAndroid } from '@/lib/tauri';
import { BookSkeletonLoading } from '@/components/reader/BookSkeletonLoading';
import { triggerHaptic } from '@/lib/haptics';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import { useToastStore } from '@/store/toastStore';
import { useLibraryStore } from '@/store/libraryStore';
import { anilistAuth } from '@/auth';
import { safeUpdateMediaListEntry, searchMedia } from '@/lib/anilist';
import { CompletionPromptDialog } from './CompletionPromptDialog';
import { MangaCanvas } from './MangaCanvas';
import { FloatingPageNumber } from './FloatingPageNumber';
import { MangaSidebar } from './MangaSidebar';
import { isSelectionOrNoteActive, isTouchOnSelectionOrModal } from '@/lib/selectionLock';
import { AdvancedSettingsPanel } from './AdvancedSettingsPanel';
import { MangaProgressBar } from './MangaProgressBar';
import { NavigationOverlay } from './NavigationOverlay';
import { MangaReaderHeader } from './MangaReaderHeader';
import { useMangaKeyboard } from './hooks/useMangaKeyboard';
import { imageCache } from './hooks/useMangaPreloader';
import { clearOnlineImageCache } from './hooks/useUnifiedImageDecode';
import { useReadingSession } from '@/hooks/useReadingSession';
import { syncReaderStatusBar, restoreAppStatusBar } from '@/lib/statusBarTheme';

// Import manga reader styles
import '@/styles/manga-reader.css';

const PLACEHOLDER: [number, number] = [800, 1200];

// Props for local manga
interface LocalMangaReaderProps {
    mode: 'local';
    bookId: number;
    bookPath: string;
    title?: string;
    totalPages?: number;
    onClose: () => void;
    onNextChapter?: () => void;
}

// Props for online manga
interface OnlineMangaReaderProps {
    mode: 'online';
    sourceConfig: OnlineSourceConfig;
    onClose: () => void;
    onChapterChange?: (chapterId: string) => Promise<{ pageUrls: string[]; chapterTitle: string }>;
    onNextChapter?: () => void;
}

export type MangaReaderProps = LocalMangaReaderProps | OnlineMangaReaderProps;

/**
 * Root manga reader component.
 * Full-screen overlay orchestrating all sub-components.
 * Supports both local files and online sources.
 */
export function MangaReader(props: MangaReaderProps) {
    const { onClose, onNextChapter } = props;
    const mode = props.mode;
    
    const openManga = useMangaContentStore(s => s.openManga);
    const openOnlineManga = useMangaContentStore(s => s.openOnlineManga);
    const closeManga = useMangaContentStore(s => s.closeManga);
    const sourceType = useMangaContentStore(s => s.sourceType);
    const currentPage = useMangaContentStore(s => s.currentPage);
    const setCurrentPage = useMangaContentStore(s => s.setCurrentPage);
    const setOnlineChapter = useMangaContentStore(s => s.setOnlineChapter);
    const mangaTotalPages = useMangaContentStore(s => s.totalPages);
    const pageDimensions = useMangaContentStore(s => s.pageDimensions);
    const mergePageDimensions = useMangaContentStore(s => s.mergePageDimensions);
    const isLoading = useMangaContentStore(s => s.isLoading);
    const error = useMangaContentStore(s => s.error);
    const setLoading = useMangaContentStore(s => s.setLoading);
    const setError = useMangaContentStore(s => s.setError);
    const bookId = useMangaContentStore(s => s.bookId);
    const onlineSource = useMangaContentStore(s => s.onlineSource);
    const resetUI = useMangaUIStore(s => s.resetUI);
    const theme = useMangaSettingsStore(s => s.theme);

    // Guard: don't save progress until initialization + resume is complete
    const initCompleteRef = useRef(false);
    const hasShownResumeToastRef = useRef(false);

    const [showCompletionPrompt, setShowCompletionPrompt] = useState(false);
    const [completionData, setCompletionData] = useState<{mediaId: number, title: string, totalChapters: number, token: string} | null>(null);

    // Extract stable values from props for dependencies
    const localBookId = mode === 'local' ? props.bookId : null;
    const localBookPath = mode === 'local' ? props.bookPath : null;
    const localTitle = mode === 'local' ? (props.title ?? '') : '';
    const localTotalPages = mode === 'local' ? (props.totalPages ?? 0) : 0;
    const onlineConfig = mode === 'online' ? props.sourceConfig : null;
    const onlineOnChapterChange = mode === 'online' ? props.onChapterChange : undefined;

    // Always start each reader session with a clean UI state.
    useEffect(() => {
        resetUI();
    }, [resetUI]);

    // Track reading session time (only for local books currently)
    useReadingSession(localBookId);

    // Initialize manga state based on mode
    useEffect(() => {
        let cancelled = false;

        const initLocal = async () => {
            if (localBookId === null || localBookPath === null) return;
            
            setLoading(true);
            setError(null);
            try {
                // Try to open via IPC
                const { invoke } = await import('@tauri-apps/api/core');
                const metadata = await invoke<{
                    title: string;
                    page_count: number;
                    page_dimensions?: [number, number][];
                }>('open_manga', { bookId: localBookId, path: localBookPath });

                if (cancelled) return;

                openManga(
                    localBookId,
                    localBookPath,
                    metadata.title || localTitle,
                    metadata.page_count || localTotalPages,
                    metadata.page_dimensions
                );

                // Load reading progress and resume from last page
                try {
                    const progress = await api.getReadingProgress(localBookId);
                    if (cancelled) return;
                    if (progress && progress.currentPage !== undefined) {
                        logger.debug('[MangaReader] Resuming from page:', progress.currentPage);
                        setCurrentPage(progress.currentPage);
                        if (progress.currentPage > 0 && !hasShownResumeToastRef.current) {
                            hasShownResumeToastRef.current = true;
                            useToastStore.getState().addToast({
                                id: 'resume-reading',
                                title: 'Resuming reading',
                                description: `Page ${progress.currentPage + 1} of ${metadata.page_count}`,
                                variant: 'info',
                                duration: 3000,
                            });
                        }
                    }
                } catch (progressErr) {
                    logger.warn('[MangaReader] Failed to load reading progress:', progressErr);
                }

                if (!cancelled) {
                    initCompleteRef.current = true;
                }
            } catch (err) {
                if (cancelled) return;
                logger.error('[MangaReader] Backend open_manga failed:', err);
                
                const message = getErrorMessage(err);
                const errorStr = message.toLowerCase();
                if (localBookPath?.toLowerCase().endsWith('.cbr') || localBookPath?.toLowerCase().endsWith('.rar')) {
                    setError('CBR/RAR formats are not natively supported by the manga reader. Please convert the book to CBZ format or EPUB.');
                } else if (errorStr.includes('invalid') || errorStr.includes('unsupported')) {
                    setError('Failed to open manga: The archive may be corrupted or in an unsupported format.');
                } else {
                    setError(message);
                }
                
                initCompleteRef.current = true;
            }
            if (!cancelled) {
                setLoading(false);
            }
        };

        const initOnline = async () => {
            if (!onlineConfig) return;
            
            setLoading(true);
            setError(null);
            
            try {
                openOnlineManga(onlineConfig);
                
                // Try to load saved progress for this online manga
                const progressKey = `online:${onlineConfig.sourceId}:${onlineConfig.contentId}`;
                try {
                    const savedProgress = localStorage.getItem(`shiori-manga-progress:${progressKey}`);
                    if (savedProgress) {
                        const { chapterId, page } = JSON.parse(savedProgress);
                        const savedPage = typeof page === 'number' ? Math.max(0, page) : 0;

                        if (chapterId === onlineConfig.chapterId && savedPage > 0 && !hasShownResumeToastRef.current) {
                            hasShownResumeToastRef.current = true;
                            const clampedPage = Math.min(savedPage, Math.max(0, onlineConfig.pageUrls.length - 1));
                            setCurrentPage(clampedPage);
                            useToastStore.getState().addToast({
                                id: 'resume-reading',
                                title: 'Resuming reading',
                                description: `Page ${clampedPage + 1} of ${onlineConfig.pageUrls.length}`,
                                variant: 'info',
                                duration: 3000,
                            });
                        }
                    }
                } catch {
                    // Ignore progress load errors
                }
                
                initCompleteRef.current = true;
            } catch (err) {
                if (cancelled) return;
                setError(err ? getErrorMessage(err) : 'Failed to load online manga');
            }
            
            if (!cancelled) {
                setLoading(false);
            }
        };

        if (mode === 'local') {
            initLocal();
        } else {
            initOnline();
        }

        return () => {
            cancelled = true;
            initCompleteRef.current = false;
            
            // Cleanup based on mode
            if (mode === 'local' && localBookId !== null) {
                // Release the backend ZIP archive to free ~200MB/book
                api.closeManga(localBookId).catch(err =>
                    logger.warn('[MangaReader] Failed to close manga backend:', err)
                );
                imageCache.clear();
            } else {
                // Clear online image cache
                clearOnlineImageCache();
            }
            
            // Cleanup frontend state
            closeManga();
        };
    }, [mode, localBookId, localBookPath, localTitle, localTotalPages, onlineConfig,
        onlineOnChapterChange, openManga, openOnlineManga, closeManga, setLoading, setError, setCurrentPage, setOnlineChapter]);

    // Apply theme on mount
    useEffect(() => {
        document.documentElement.setAttribute('data-manga-theme', theme);
    }, [theme]);

    // Sync Android system-bar color with the manga reading surface.
    // Manga themes are 'light'|'dark'; map to the nearest ReaderTheme:
    // light -> sepia (#F4ECD8 canvas), dark -> black (#000000 canvas).
    useEffect(() => {
        syncReaderStatusBar(theme === 'light' ? 'sepia' : 'black');
        return () => restoreAppStatusBar();
    }, [theme]);

    // Keep onNextChapter updated in the UI store
    useEffect(() => {
        useMangaUIStore.getState().setOnNextChapter(props.onNextChapter);
        return () => {
            useMangaUIStore.getState().setOnNextChapter(undefined);
        };
    }, [props.onNextChapter]);

    // Progressively fetch real page dimensions (local only)
    const fetchedDimsRef = useRef(new Set<number>());

    useEffect(() => {
        if (sourceType !== 'local' || !bookId || mangaTotalPages === 0 || !initCompleteRef.current) return;

        const start = Math.max(0, currentPage - 10);
        const end = Math.min(mangaTotalPages, currentPage + 20);
        const needed: number[] = [];

        for (let i = start; i < end; i++) {
            if (!fetchedDimsRef.current.has(i)) {
                // Check if still placeholder
                const dim = pageDimensions[i];
                if (!dim || (dim[0] === PLACEHOLDER[0] && dim[1] === PLACEHOLDER[1])) {
                    needed.push(i);
                } else {
                    // Already real, mark as fetched
                    fetchedDimsRef.current.add(i);
                }
            }
        }

        if (needed.length === 0) return;

        let cancelled = false;
        api.getMangaPageDimensions(bookId, needed).then(dims => {
            if (cancelled) return;
            for (const idx of needed) fetchedDimsRef.current.add(idx);
            mergePageDimensions(needed, dims);
        }).catch(err => {
            logger.warn('[MangaReader] Failed to fetch page dimensions:', err);
        });

        return () => { cancelled = true; };
    }, [sourceType, bookId, currentPage, mangaTotalPages, pageDimensions, mergePageDimensions]);
    // Track latest state for saving progress without dependency churn
    const progressStateRef = useRef({ currentPage, mangaTotalPages, onlineSource, sourceType, bookId });
    useEffect(() => {
        progressStateRef.current = { currentPage, mangaTotalPages, onlineSource, sourceType, bookId };
    }, [currentPage, mangaTotalPages, onlineSource, sourceType, bookId]);

    const saveProgressTimerRef = useRef<number | null>(null);

    // False once the reader unmounts. UI state writes inside flushProgressNow's async
    // continuations are guarded with this so a close is never followed by ghost setState.
    const mountedRef = useRef(false);

    // Single-flight guards: a visibility/unmount flush must not run concurrently with
    // one already in flight. If a flush is requested while another runs, it is queued
    // once and re-run when the current one finishes, so the newest page's progress is
    // never dropped (e.g. debounce fired on page N, user flips to N+1 and closes).
    const flushInFlightRef = useRef(false);
    const flushQueuedRef = useRef(false);
    const flushProgressNowRef = useRef<() => Promise<void>>(async () => {});

    const flushProgressNow = useCallback(async () => {
        if (flushInFlightRef.current) {
            flushQueuedRef.current = true;
            return;
        }

        if (saveProgressTimerRef.current) {
            window.clearTimeout(saveProgressTimerRef.current);
            saveProgressTimerRef.current = null;
        }

        if (!initCompleteRef.current) return;

        const { currentPage, mangaTotalPages, onlineSource, sourceType, bookId } = progressStateRef.current;

        if (currentPage === 0 && mangaTotalPages === 0) {
            return;
        }

        flushInFlightRef.current = true;

        try {
            const progressPercent = mangaTotalPages > 0 
                ? ((currentPage + 1) / mangaTotalPages) * 100 
                : 0;
            
            if (sourceType === 'local' && bookId) {
                await api.saveReadingProgress(
                    bookId,
                    `page_${currentPage}`,
                    progressPercent,
                    currentPage,
                    mangaTotalPages
                );
                logger.debug('[MangaReader] Saved local progress:', { currentPage, total: mangaTotalPages, percent: progressPercent });

                const libBook = useLibraryStore.getState().books.find(b => b.id === bookId);
                if (libBook && currentPage === mangaTotalPages - 1) {
                    const anilistToken = await anilistAuth.getAccessToken();
                    if (anilistToken) {
                        const match = libBook.title.match(/chapter\s+(\d+)/i) || libBook.title.match(/(?:ch|c)\.?\s*(\d+)/i);
                        const chapterNum = match ? parseInt(match[1]) : 0;
                        
                        try {
                            let mediaId = libBook.anilist_id ? Number(libBook.anilist_id) : null;
                            
                            // Auto-match
                            if (!mediaId) {
                                const results = await searchMedia(libBook.title, anilistToken);
                                if (results && results.length > 0) {
                                    mediaId = results[0].id;
                                    const updatedBook = { ...libBook, anilist_id: mediaId.toString() };
                                    await api.updateBook(updatedBook);
                                    useLibraryStore.getState().updateBook(updatedBook);
                                }
                            }
                            
                            if (mediaId && mountedRef.current) {
                                // Local manga usually means one file is the whole book or volume. Let's just prompt.
                                // Order: progress persistence, AniList auto-match and the book update above run
                                // unconditionally — they are safe after unmount and must not be lost. Only the
                                // prompt UI is mount-guarded.
                                setCompletionData({
                                    mediaId,
                                    title: libBook.title,
                                    totalChapters: chapterNum,
                                    token: anilistToken
                                });
                                setShowCompletionPrompt(true);
                            }
                        } catch (err) {
                            logger.warn('[MangaReader] Failed to sync local manga to AniList:', err);
                        }
                    }
                }
            } else if (sourceType === 'online' && onlineSource) {
                // Save online progress to localStorage
                const progressKey = `online:${onlineSource.sourceId}:${onlineSource.contentId}`;
                localStorage.setItem(`shiori-manga-progress:${progressKey}`, JSON.stringify({
                    chapterId: onlineSource.chapterId,
                    page: currentPage,
                    timestamp: Date.now(),
                }));
                
                // Also save to library database if the user added it
                const expectedPath = `online-manga://${onlineSource.sourceId}/${onlineSource.contentId}`;
                const libBook = useLibraryStore.getState().books.find(b => b.file_path === expectedPath);
                if (libBook) {
                    await api.saveReadingProgress(
                        libBook.id!,
                        `${onlineSource.chapterId}|${onlineSource.chapterTitle}|${currentPage}`,
                        progressPercent,
                        currentPage,
                        mangaTotalPages
                    );
                }

                if (currentPage === mangaTotalPages - 1) {
                    const anilistToken = await anilistAuth.getAccessToken();
                    if (anilistToken) {
                        const chapterInfo = onlineSource.chapters.find(c => c.id === onlineSource.chapterId);
                        const chapterNum = typeof chapterInfo?.number === 'number' ? Math.floor(chapterInfo.number) : 0;
                        
                        try {
                            let mediaId = libBook?.anilist_id ? Number(libBook.anilist_id) : null;
                            
                            // Auto-match
                            if (!mediaId) {
                                const titleToSearch = onlineSource.contentTitle || libBook?.title;
                                if (titleToSearch) {
                                    const results = await searchMedia(titleToSearch, anilistToken);
                                    if (results && results.length > 0) {
                                        mediaId = results[0].id;
                                        
                                        // If it's a library book, save the matched ID
                                        if (libBook) {
                                            const updatedBook = { ...libBook, anilist_id: mediaId.toString() };
                                            await api.updateBook(updatedBook);
                                            useLibraryStore.getState().updateBook(updatedBook);
                                        }
                                    }
                                }
                            }
                            
                            if (mediaId) {
                                const maxChapterNum = Math.max(...onlineSource.chapters.map(c => typeof c.number === 'number' ? Math.floor(c.number) : 0));
                                const isLastChapter = chapterNum >= maxChapterNum && chapterNum > 0;
                                
                                // Order: auto-match, book update and (non-last chapter) AniList entry sync above
                                // run unconditionally after unmount; only the prompt UI is mount-guarded.
                                if (isLastChapter && mountedRef.current) {
                                    setCompletionData({
                                        mediaId,
                                        title: onlineSource.contentTitle || libBook?.title || '',
                                        totalChapters: chapterNum,
                                        token: anilistToken
                                    });
                                    setShowCompletionPrompt(true);
                                } else {
                                    await safeUpdateMediaListEntry(mediaId, chapterNum, 'CURRENT', anilistToken);
                                    logger.debug(`[MangaReader] Synced online progress to AniList for ${mediaId}`);
                                }
                            }
                        } catch (err) {
                            logger.warn('[MangaReader] Failed to sync online manga to AniList:', err);
                        }
                    }
                }

                logger.debug('[MangaReader] Saved online progress:', { 
                    sourceId: onlineSource.sourceId,
                    contentId: onlineSource.contentId,
                    chapterId: onlineSource.chapterId,
                    currentPage, 
                    total: mangaTotalPages,
                    inLibrary: !!libBook
                });
            }
        } catch (err) {
            logger.warn('[MangaReader] Failed to save reading progress:', err);
        } finally {
            flushInFlightRef.current = false;
            if (flushQueuedRef.current) {
                flushQueuedRef.current = false;
                // Call through the ref: avoids a self-reference inside the useCallback deps.
                void flushProgressNowRef.current();
            }
        }
    }, []);

    // Keep the latest closure callable for the single-flight requeue above.
    useEffect(() => {
        flushProgressNowRef.current = flushProgressNow;
    }, [flushProgressNow]);

    // Save reading progress when page changes (debounced)
    useEffect(() => {
        if (!initCompleteRef.current) return;
        if (currentPage === 0 && mangaTotalPages === 0) return;

        if (saveProgressTimerRef.current) {
            window.clearTimeout(saveProgressTimerRef.current);
        }
        
        saveProgressTimerRef.current = window.setTimeout(() => {
            void flushProgressNow();
        }, 1000);
        
        return () => {
            if (saveProgressTimerRef.current) {
                window.clearTimeout(saveProgressTimerRef.current);
                saveProgressTimerRef.current = null;
            }
        };
    }, [currentPage, mangaTotalPages, flushProgressNow]);

    // Tracks mount state: cleared in this cleanup so an unmount-triggered flush sees
    // the reader as gone (vs. an app background) and skips only the prompt UI.
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    // Ensure progress is flushed on visibility change (app backgrounded on Android)
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                void flushProgressNow();
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            void flushProgressNow(); // Flush on unmount too
        };
    }, [flushProgressNow]);

    // Close handler
    const handleClose = useCallback(() => {
        void flushProgressNow(); // Flush immediately before closing

        if (sourceType === 'local' && bookId) {
            // Release the backend ZIP archive to free memory

            api.closeManga(bookId).catch(err =>
                logger.warn('[MangaReader] Failed to close manga backend:', err)
            );
            imageCache.clear();
        } else {
            clearOnlineImageCache();
        }
        closeManga();
        onClose();
    }, [sourceType, bookId, closeManga, onClose]);

    // ────────────────────────────────────────────────────────────
    // TOUCH SWIPE NAVIGATION
    // ────────────────────────────────────────────────────────────
    const touchStartRef = useRef<{ x: number, y: number, time: number } | null>(null);

    const handleTouchStart = useCallback((e: React.TouchEvent) => {
        const target = e.target as Element;
        if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(target)) {
            touchStartRef.current = null;
            return;
        }
        if (e.touches.length !== 1) return;
        touchStartRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
            time: Date.now()
        };
    }, []);

    const handleTouchEnd = useCallback((e: React.TouchEvent) => {
        const target = e.target as Element;
        if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(target)) {
            touchStartRef.current = null;
            return;
        }
        if (!touchStartRef.current) return;
        const touchStart = touchStartRef.current;
        touchStartRef.current = null;
        
        const readingMode = useMangaSettingsStore.getState().readingMode;
        if (readingMode === 'strip' || readingMode === 'webtoon' || readingMode === 'manhwa') {
            return; // Scroll modes handle themselves
        }

        if (e.changedTouches.length !== 1) return;
        if (useMangaUIStore.getState().isZoomed) return;
        const touchEnd = e.changedTouches[0];

        const dx = touchEnd.clientX - touchStart.x;
        const dy = touchEnd.clientY - touchStart.y;
        const dt = Date.now() - touchStart.time;

        if (dt < 400 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            const rtl = useMangaSettingsStore.getState().readingDirection === 'rtl';
            const nextPage = useMangaContentStore.getState().nextPage;
            const prevPage = useMangaContentStore.getState().prevPage;
            
            triggerHaptic(12);
            if (dx < 0) {
                // Swipe Left -> Next Page (in LTR), Prev Page (in RTL)
                rtl ? prevPage(1) : nextPage(1);
            } else {
                // Swipe Right -> Prev Page (in LTR), Next Page (in RTL)
                rtl ? nextPage(1) : prevPage(1);
            }
        }
    }, []);

    const handleDoubleClick = useCallback((_e: React.MouseEvent) => {
        const uiStore = useMangaUIStore.getState();
        uiStore.setTopBarVisible(true);
        if (!isAndroid) {
            uiStore.toggleSidebar();
        } else {
            uiStore.closeSidebar();
        }
    }, []);

    // Register keyboard shortcuts
    useMangaKeyboard(handleClose);

    if (isLoading) {
        return (
            <BookSkeletonLoading
                title={(props.mode === 'local' ? props.title : props.sourceConfig?.contentTitle) || 'Manga Reader'}
                message="Loading manga pages..."
                format="manga"
            />
        );
    }

    if (error) {
        return (
            <div className="manga-reader" data-manga-theme={theme}>
                <div className="manga-loading-screen">
                    <span className="manga-loading-text" style={{ color: 'var(--manga-accent)' }}>
                        Error: {error}
                    </span>
                    <button type="button" className="manga-btn-done" onClick={handleClose}>
                        Close
                    </button>
                </div>
            </div>
        );
    }

    // Get onChapterChange from props if online mode
    const onChapterChange = props.mode === 'online' ? props.onChapterChange : undefined;

    return (
        <div 
            className="manga-reader" 
            data-manga-theme={theme}
            tabIndex={-1}
            onDoubleClick={handleDoubleClick}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
        >
            <MangaReaderHeader 
                onClose={handleClose} 
                onChapterChange={onChapterChange}
            />
            <MangaCanvas />
            <NavigationOverlay onNextChapter={onNextChapter} />
            <MangaSidebar />
            <AdvancedSettingsPanel />
            <MangaProgressBar />
            <FloatingPageNumber />
            {completionData && (
                <CompletionPromptDialog
                    isOpen={showCompletionPrompt}
                    onClose={() => setShowCompletionPrompt(false)}
                    mangaTitle={completionData.title}
                    mediaId={completionData.mediaId}
                    anilistToken={completionData.token}
                    totalChapters={completionData.totalChapters}
                    onComplete={() => setShowCompletionPrompt(false)}
                />
            )}
        </div>
    );
}
