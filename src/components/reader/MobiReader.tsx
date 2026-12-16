import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { api, isAndroid } from '@/lib/tauri';
import type { BookMetadata, Chapter } from '@/lib/tauri';
import { ChevronLeft, ChevronRight, Loader2, AlertCircle } from '@/components/icons';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import { useReaderUIStore, useReadingSettings } from '@/store/premiumReaderStore';
import { useDoodleStore } from '@/store/doodleStore';
import { useToastStore } from '@/store/toastStore';
import { usePremiumReaderKeyboard } from '@/hooks/usePremiumReaderKeyboard';
import { useReaderAutoHide } from '@/hooks/useReaderAutoHide';
import { useReaderTheme } from '@/hooks/useReaderTheme';
import { useReadingSession } from '@/hooks/useReadingSession';
import { ReaderTopBar } from './ReaderTopBar';
import { BookSkeletonLoading } from './BookSkeletonLoading';
import { triggerHaptic } from '@/lib/haptics';
import { PremiumSidebar } from './PremiumSidebar';
import { TextSelectionToolbar } from './TextSelectionToolbar';
import { ReaderAnnotationTooltip } from './ReaderAnnotationTooltip';
import { isSelectionOrNoteActive, isTouchOnSelectionOrModal } from '@/lib/selectionLock';
import { DoodleCanvas } from './DoodleCanvas';
import { DoodleToolbar } from './DoodleToolbar';
import { sanitizeBookContent } from '@/lib/sanitize';
import { applyHighlightsToDOM, scrollToAnnotationMark } from '@/lib/highlightAnnotations';
import { waitForStableReaderLayout } from './PremiumEpubReader';
import { scrollCanvasToSearchTerm } from '@/lib/sceneHighlight';
import { resolveReadingFontCss } from '@/lib/readingFonts';
import { BookOpen, Highlighter, Search } from '@/components/icons';
import { ReaderTooltip } from './ReaderTooltip';
import '@/styles/premium-reader.css';

interface MobiReaderProps {
    bookPath: string;
    bookId: number;
    onClose: () => void;
}

type SidebarNavigateHandler = (chapterIndex: number, searchTerm?: string | null) => void;

export function MobiReader({ bookPath, bookId, onClose }: MobiReaderProps) {
    const { isFocusMode } = useReaderAutoHide();
    const toggleSidebar = useReaderUIStore(state => state.toggleSidebar);
    const setScrollProgress = useReaderUIStore(state => state.setScrollProgress);
    const { theme, fontSize, fontFamily, lineHeight, width } = useReadingSettings();

    const isDoodleMode = useDoodleStore(state => state.isDoodleMode);
    const toggleDoodleMode = useDoodleStore(state => state.toggleDoodleMode);
    const setActivePage = useDoodleStore(state => state.setActivePage);

    useReadingSession(bookId);

    const [metadata, setMetadata] = useState<BookMetadata | null>(null);
    const [currentChapter, setCurrentChapter] = useState<Chapter | null>(null);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [progressPercentage, setProgressPercentage] = useState(0);

    const containerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const readerContainerRef = useRef<HTMLDivElement>(null);
    const scrollPositionsRef = useRef<Map<number, number>>(new Map());
    const rememberScrollPosition = (index: number, ratio: number) => {
      const map = scrollPositionsRef.current;
      if (map.has(index)) map.delete(index);
      map.set(index, ratio);
      while (map.size > 100) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    };
    const saveProgressTimerRef = useRef<number | null>(null);
    const currentIndexRef = useRef(0);
    const currentChapterRef = useRef<Chapter | null>(null);
    const metadataRef = useRef<BookMetadata | null>(null);
    const loadBookRef = useRef<() => Promise<void>>(async () => { });
    const hasShownResumeToastRef = useRef(false);

    // ── Reader Theme ──
    useReaderTheme(readerContainerRef, theme);

    const sanitizedContent = useMemo(
        () => (currentChapter ? sanitizeBookContent(currentChapter.content) : ''),
        [currentChapter]
    );

    useEffect(() => {
        if (contentRef.current && sanitizedContent) {
            contentRef.current.innerHTML = sanitizedContent;
        }
    }, [sanitizedContent]);

    useEffect(() => {
        metadataRef.current = metadata;
    }, [metadata]);

    const flushProgressNow = useCallback(() => {
        const totalChapters = metadataRef.current?.total_chapters ?? 1;
        const chapterIndex = currentIndexRef.current;
        const container = containerRef.current;

        let scrollRatio = scrollPositionsRef.current.get(chapterIndex) ?? 0;
        if (container) {
            const { scrollTop, scrollHeight, clientHeight } = container;
            scrollRatio = scrollHeight > clientHeight
                ? scrollTop / (scrollHeight - clientHeight)
                : 0;
            rememberScrollPosition(chapterIndex, scrollRatio);
        }

        const progressPercent = ((chapterIndex + scrollRatio) / totalChapters) * 100;
        const location = scrollRatio > 0
            ? `mobi-chapter-${chapterIndex}:scroll_${scrollRatio.toFixed(6)}`
            : `mobi-chapter-${chapterIndex}`;
        const cfi = `epubcfi(/0/${chapterIndex}!/scroll/${scrollRatio.toFixed(6)})`;

        api.saveReadingProgress(bookId, location, Math.min(100, progressPercent), undefined, undefined, cfi)
            .catch(() => { /* silently ignore */ });
    }, [bookId]);

    // ── Chapter Loading ──
    const loadChapter = useCallback(async (index: number, initialScrollRatio?: number, searchTerm?: string | null) => {
        // If jumping to a scene in the current chapter, scroll immediately
        if (index === currentIndexRef.current && searchTerm?.trim() && containerRef.current) {
            scrollCanvasToSearchTerm(containerRef.current, searchTerm);
        }

        try {
            setIsLoading(true);

            // Save current scroll position before navigating away
            if (containerRef.current && currentChapterRef.current) {
                const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
                const scrollRatio = scrollHeight > clientHeight
                    ? scrollTop / (scrollHeight - clientHeight)
                    : 0;
                rememberScrollPosition(currentIndexRef.current, scrollRatio);
            }

            const chapter = await api.getBookChapter(bookId, index);
            currentChapterRef.current = chapter;
            currentIndexRef.current = index;
            setCurrentChapter(chapter);
            setCurrentIndex(index);
            setIsLoading(false);

            // Robust scroll restoration for Android and slower WebViews
            let attempts = 0;
            const targetRatio = (initialScrollRatio !== undefined && initialScrollRatio > 0)
                ? initialScrollRatio
                : (scrollPositionsRef.current.get(index) || 0);

            const attemptScroll = () => {
                if (!containerRef.current || useReaderUIStore.getState().pendingAnnotationId) return;

                if (searchTerm?.trim()) {
                    const scrolled = scrollCanvasToSearchTerm(containerRef.current, searchTerm);
                    if (scrolled) return;
                }

                const { scrollHeight, clientHeight } = containerRef.current;
                
                // If content is scrollable and we have a target ratio
                if (scrollHeight > clientHeight && targetRatio > 0 && !searchTerm?.trim()) {
                    containerRef.current.scrollTop = targetRatio * (scrollHeight - clientHeight);
                } else if (targetRatio === 0 && !searchTerm?.trim()) {
                    containerRef.current.scrollTop = 0;
                }

                attempts++;
                // On Android WebViews, layout (especially images) can take time. We retry for up to 1000ms.
                if (attempts < 15) {
                    setTimeout(attemptScroll, 70);
                }
            };

            // Wait for fonts/images/columns to settle before measuring, so the
            // target ratio is computed against final layout (same fix as EPUB).
            await waitForStableReaderLayout(containerRef.current);
            requestAnimationFrame(() => {
                setTimeout(attemptScroll, 50);
            });

            // Save progress
            const totalChapters = metadata?.total_chapters ?? 1;
            const scrollRatio = targetRatio > 0 ? targetRatio : (scrollPositionsRef.current.get(index) || 0);
            const progressPercent = ((index + scrollRatio) / totalChapters) * 100;
            const location = scrollRatio > 0
                ? `mobi-chapter-${index}:scroll_${scrollRatio.toFixed(6)}`
                : `mobi-chapter-${index}`;
            const cfi = `epubcfi(/0/${index}!/scroll/${scrollRatio.toFixed(6)})`;

            api.saveReadingProgress(bookId, location, Math.min(100, progressPercent), undefined, undefined, cfi)
                .catch(() => { /* silently ignore */ });

            setActivePage(`mobi-${bookId}`);
        } catch (err) {
            logger.error('[MobiReader] Error loading chapter:', err);
            setError(getErrorMessage(err) || 'Failed to load chapter');
            setIsLoading(false);
        }
    }, [bookId, metadata, setActivePage]);

    // ── Book Loading ──
    const loadBook = useCallback(async () => {
        try {
            setIsLoading(true);
            setError(null);

            logger.debug('[MobiReader] Opening book:', bookId, bookPath);

            const formatString = bookPath.endsWith('.azw3') ? 'azw3' : 'mobi';
            const bookMetadata = await api.openBookRenderer(bookId, bookPath, formatString);
            setMetadata(bookMetadata);

            // Restore saved progress
            let startIndex = 0;
            let savedScrollRatio = 0;
            try {
                const progress = await api.getReadingProgress(bookId);
                if (progress) {
                    // CFI-based restore
                    if (progress.cfiLocation?.startsWith('epubcfi(') && progress.cfiLocation.endsWith(')')) {
                        const cfiInner = progress.cfiLocation.slice(8, -1);
                        const cfiParts = cfiInner.split('!/');
                        if (cfiParts.length === 2) {
                            const pathParts = cfiParts[0].split('/').filter(Boolean);
                            if (pathParts.length >= 2) {
                                const idx = parseInt(pathParts[1], 10);
                                if (!Number.isNaN(idx) && idx >= 0 && idx < bookMetadata.total_chapters) {
                                    startIndex = idx;
                                }
                            }
                            const scrollMatch = cfiParts[1].match(/^scroll\/([0-9.]+)/);
                            if (scrollMatch) {
                                const ratio = parseFloat(scrollMatch[1]);
                                if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
                                    savedScrollRatio = ratio;
                                }
                            }
                        }
                    } else if (progress.currentLocation) {
                        // Legacy location formats
                        const loc = progress.currentLocation;
                        const chapterMatch = loc.match(/mobi-chapter-(\d+)/);
                        if (chapterMatch) {
                            const idx = parseInt(chapterMatch[1], 10);
                            if (!Number.isNaN(idx) && idx >= 0 && idx < bookMetadata.total_chapters) {
                                startIndex = idx;
                            }
                        }
                        const scrollMatch = loc.match(/scroll_([0-9.]+)/);
                        if (scrollMatch) {
                            const ratio = parseFloat(scrollMatch[1]);
                            if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
                                savedScrollRatio = ratio;
                            }
                        }
                        // Legacy mobi-progress-XX format
                        if (loc.startsWith('mobi-progress-')) {
                            const pct = parseFloat(loc.replace('mobi-progress-', ''));
                            if (!Number.isNaN(pct) && pct > 0) {
                                savedScrollRatio = pct / 100;
                            }
                        }
                    }
                }
            } catch {
                // Silently ignore
            }

            await loadChapter(startIndex, savedScrollRatio);

            if ((startIndex > 0 || savedScrollRatio > 0) && !hasShownResumeToastRef.current) {
                hasShownResumeToastRef.current = true;
                useToastStore.getState().addToast({
                    id: 'resume-reading',
                    title: 'Resuming reading',
                    description: `Chapter ${startIndex + 1} of ${bookMetadata.total_chapters}`,
                    variant: 'info',
                    duration: 3000,
                });
            }
        } catch (err) {
            logger.error('[MobiReader] Error loading book:', err);
            setError(getErrorMessage(err) || 'Failed to load MOBI file');
            setIsLoading(false);
        }
    }, [bookId, bookPath, loadChapter]);

    useEffect(() => {
        loadBookRef.current = loadBook;
    }, [loadBook]);

    useEffect(() => {
        void loadBookRef.current();
        return () => {
            if (saveProgressTimerRef.current) {
                clearTimeout(saveProgressTimerRef.current);
                saveProgressTimerRef.current = null;
            }
            flushProgressNow();
            api.closeBookRenderer(bookId).catch(logger.error);
        };
    }, [bookId, flushProgressNow]);

    const handleClose = useCallback(() => {
        if (saveProgressTimerRef.current) {
            clearTimeout(saveProgressTimerRef.current);
            saveProgressTimerRef.current = null;
        }
        flushProgressNow();
        onClose();
    }, [flushProgressNow, onClose]);

    // ── Scroll Progress Tracking ──
    const handleScroll = useCallback(() => {
        if (!containerRef.current) return;

        const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
        const maxScroll = scrollHeight - clientHeight;
        const percent = maxScroll > 0 ? (scrollTop / maxScroll) * 100 : 100;

        setProgressPercentage(percent);

        // Update global scroll progress for UI
        const totalChapters = metadata?.total_chapters ?? 1;
        const chapterFraction = percent / 100;
        const globalProgress = ((currentIndex + chapterFraction) / totalChapters) * 100;
        setScrollProgress(Math.min(100, Math.max(0, globalProgress)));

        // Debounced save to backend
        if (saveProgressTimerRef.current) clearTimeout(saveProgressTimerRef.current);
        saveProgressTimerRef.current = window.setTimeout(() => {
            const scrollRatio = maxScroll > 0 ? scrollTop / maxScroll : 0;
            const progressPercent = ((currentIndex + scrollRatio) / totalChapters) * 100;
            const location = scrollRatio > 0
                ? `mobi-chapter-${currentIndex}:scroll_${scrollRatio.toFixed(6)}`
                : `mobi-chapter-${currentIndex}`;
            const cfi = `epubcfi(/0/${currentIndex}!/scroll/${scrollRatio.toFixed(6)})`;
            api.saveReadingProgress(bookId, location, Math.min(100, progressPercent), undefined, undefined, cfi)
                .catch(e => logger.error('[MobiReader] Error saving progress:', e));
        }, 2000);
    }, [bookId, currentIndex, metadata, setScrollProgress]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        el.addEventListener('scroll', handleScroll, { passive: true });
        return () => el.removeEventListener('scroll', handleScroll);
    }, [handleScroll]);

    // ── Annotation Highlights ──
    useEffect(() => {
        if (!currentChapter || isLoading) return;

        let cancelled = false;

        const applyAnnotationsNow = async () => {
            const container = contentRef.current || containerRef.current;
            if (!container) return;

            try {
                const annotations = await api.getAnnotations(bookId);
                const chapterLocation = `mobi-chapter-${currentIndex}`;
                const chapterAnnotations = annotations.filter(
                    (a) => a.location === chapterLocation || a.location.startsWith(`${chapterLocation}:`)
                );
                applyHighlightsToDOM(container, chapterAnnotations);

                const pendingId = useReaderUIStore.getState().pendingAnnotationId;
                if (pendingId) {
                    const scrolled = scrollToAnnotationMark(container, pendingId);
                    if (scrolled) {
                        useReaderUIStore.getState().setPendingAnnotationId(null);
                    }
                }
            } catch {
                // Silently ignore
            }
        };

        const timerId = window.setTimeout(applyAnnotationsNow, 60);
        const handleAnnotationChanged = () => window.setTimeout(applyAnnotationsNow, 50);
        window.addEventListener('annotation-changed', handleAnnotationChanged);

        return () => {
            cancelled = true;
            window.clearTimeout(timerId);
            window.removeEventListener('annotation-changed', handleAnnotationChanged);
        };
    }, [currentChapter, currentIndex, bookId, isLoading]);

    // Dedicated reactive listener to jump directly to exact clicked annotation mark
    const pendingAnnotationId = useReaderUIStore((state) => state.pendingAnnotationId);
    useEffect(() => {
        if (!pendingAnnotationId) return;

        let attempts = 0;
        const maxAttempts = 35;

        const tryScroll = async () => {
            const container = contentRef.current || containerRef.current;
            if (!container) {
                if (attempts < maxAttempts) {
                    attempts++;
                    setTimeout(tryScroll, 80);
                }
                return;
            }

            let success = scrollToAnnotationMark(container, pendingAnnotationId);
            if (success) {
                useReaderUIStore.getState().setPendingAnnotationId(null);
                return;
            }

            try {
                const annotations = await api.getAnnotations(bookId);
                const chapterLocation = `mobi-chapter-${currentIndex}`;
                const chapterAnnotations = annotations.filter(
                    (a) => a.location === chapterLocation || a.location.startsWith(`${chapterLocation}:`)
                );
                applyHighlightsToDOM(container, chapterAnnotations);
                success = scrollToAnnotationMark(container, pendingAnnotationId);
                if (success) {
                    useReaderUIStore.getState().setPendingAnnotationId(null);
                    return;
                }
            } catch {
                // continue
            }

            if (attempts < maxAttempts) {
                attempts++;
                setTimeout(tryScroll, 80);
            } else {
                useReaderUIStore.getState().setPendingAnnotationId(null);
            }
        };

        const timerId = setTimeout(tryScroll, 40);
        return () => clearTimeout(timerId);
    }, [pendingAnnotationId, currentIndex, isLoading, bookId]);

    // ── Navigation ──
    const nextChapter = useCallback(() => {
        if (!metadata) return;
        if (currentIndex < metadata.total_chapters - 1) {
            void loadChapter(currentIndex + 1);
        }
    }, [metadata, currentIndex, loadChapter]);

    const prevChapter = useCallback(() => {
        if (currentIndex > 0) {
            void loadChapter(currentIndex - 1);
        }
    }, [currentIndex, loadChapter]);

    const nextPage = useCallback(() => {
        if (containerRef.current) {
            const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
            const isAtBottom = scrollTop + clientHeight >= scrollHeight - 50;
            if (isAtBottom) {
                nextChapter();
            } else {
                containerRef.current.scrollBy({ top: clientHeight * 0.85, behavior: 'smooth' });
            }
        }
    }, [nextChapter]);

    const prevPage = useCallback(() => {
        if (containerRef.current) {
            const { scrollTop, clientHeight } = containerRef.current;
            const isAtTop = scrollTop <= 50;
            if (isAtTop) {
                prevChapter();
            } else {
                containerRef.current.scrollBy({ top: -clientHeight * 0.85, behavior: 'smooth' });
            }
        }
    }, [prevChapter]);

    usePremiumReaderKeyboard({
        onPrevChapter: prevChapter,
        onNextChapter: nextChapter,
        onPrevPage: prevPage,
        onNextPage: nextPage,
    });

    const handleSidebarNavigate = useCallback<SidebarNavigateHandler>((chapterIndex, searchTerm) => {
        if (metadata && chapterIndex >= 0 && chapterIndex < metadata.total_chapters) {
            void loadChapter(chapterIndex, undefined, searchTerm);
        }
    }, [metadata, loadChapter]);

    const currentPageId = useMemo(() => `mobi-chapter-${currentIndex}`, [currentIndex]);

    const topBarProgress = useMemo(() => {
        if (!metadata || metadata.total_chapters <= 1) return progressPercentage;
        const chapterProgress = progressPercentage / 100;
        return ((currentIndex + chapterProgress) / metadata.total_chapters) * 100;
    }, [currentIndex, metadata, progressPercentage]);

    // IMPORTANT: Keep touch/click refs and callbacks above early returns (Rules of Hooks).
    const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
    const lastTapTimeRef = useRef<number>(0);
    const lastTouchNavigationRef = useRef<number>(0);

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
            time: Date.now(),
        };
    }, []);

    const handleTouchEnd = useCallback((e: React.TouchEvent) => {
        const target = e.target as Element;
        if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(target) || isDoodleMode) {
            touchStartRef.current = null;
            return;
        }
        if (!touchStartRef.current) return;
        const touchStart = touchStartRef.current;
        touchStartRef.current = null;
        if (e.changedTouches.length !== 1) return;

        const touchEnd = e.changedTouches[0];
        const dx = touchEnd.clientX - touchStart.x;
        const dy = touchEnd.clientY - touchStart.y;
        const dt = Date.now() - touchStart.time;

        // Vertical Scroll-Up gesture (swipe down) -> Show Top Bar
        if (dt < 500 && Math.abs(dy) > 30 && Math.abs(dy) > Math.abs(dx) * 1.5) {
            if (dy > 25) {
                useReaderUIStore.getState().setTopBarVisible(true);
            } else if (dy < -35) {
                const state = useReaderUIStore.getState();
                if (!state.isFocusMode && !state.isTopBarShortcutOnly) {
                    state.setTopBarVisible(false);
                }
            }
        }

        // Fast horizontal swipe (< 450ms, |dx| > 35)
        if (dt < 450 && Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            lastTouchNavigationRef.current = Date.now();
            triggerHaptic(12);
            if (dx < 0) {
                nextChapter();
            } else {
                prevChapter();
            }
            return;
        }

        // Double Tap detection (< 320ms apart) -> Toggle top bar
        const now = Date.now();
        const timeSinceLastTap = now - lastTapTimeRef.current;
        if (dt < 300 && Math.abs(dx) < 20 && Math.abs(dy) < 20) {
            lastTapTimeRef.current = now;
        }

        if (dt < 300 && Math.abs(dx) < 20 && Math.abs(dy) < 20 && timeSinceLastTap < 320 && timeSinceLastTap > 30) {
            lastTouchNavigationRef.current = now;
            lastTapTimeRef.current = 0;
            triggerHaptic(15);
            const uiStore = useReaderUIStore.getState();
            if (uiStore.isSidebarOpen) {
                uiStore.closeSidebar();
            } else {
                uiStore.setTopBarVisible(!uiStore.isTopBarVisible);
            }
            return;
        }

        // Single Tap (< 350ms, |dx| < 20, |dy| < 20)
        if (dt < 350 && Math.abs(dx) < 20 && Math.abs(dy) < 20) {
            const windowWidth = window.innerWidth;
            const tapX = touchEnd.clientX;
            const tapRatio = windowWidth > 0 ? tapX / windowWidth : 0.5;

            if (tapRatio < 0.25) {
                lastTouchNavigationRef.current = Date.now();
                triggerHaptic(10);
                prevChapter();
            } else if (tapRatio > 0.75) {
                lastTouchNavigationRef.current = Date.now();
                triggerHaptic(10);
                nextChapter();
            } else {
                triggerHaptic(8);
                const uiStore = useReaderUIStore.getState();
                if (uiStore.isSidebarOpen) {
                    uiStore.closeSidebar();
                } else {
                    uiStore.setTopBarVisible(!uiStore.isTopBarVisible);
                }
            }
        }
    }, [isDoodleMode, nextChapter, prevChapter]);

    const handleContainerClick = useCallback((e: React.MouseEvent) => {
        if (isDoodleMode || isSelectionOrNoteActive()) return;
        const target = e.target as Element;
        if (e.defaultPrevented || !target || typeof target.closest !== 'function') return;
        if (isTouchOnSelectionOrModal(target) || target.closest('a') || target.closest('button') || target.closest('.premium-top-bar') || target.closest('.premium-sidebar') || target.closest('.text-selection-toolbar') || target.closest('.doodle-toolbar')) {
            return;
        }
        if (Date.now() - lastTouchNavigationRef.current < 400) return;
        if (window.getSelection()?.toString().trim()) return;

        triggerHaptic(10);
        const uiStore = useReaderUIStore.getState();
        if (uiStore.isSidebarOpen) {
            uiStore.closeSidebar();
        } else {
            uiStore.setTopBarVisible(!uiStore.isTopBarVisible);
        }
    }, [isDoodleMode]);

    // ── Error State ──
    if (error) {
        return (
            <div className="premium-reader premium-reader--error">
                <div className="premium-error-container">
                    <AlertCircle className="premium-error-icon" />
                    <p className="premium-error-title">{error}</p>
                    <p className="premium-error-subtitle">Try opening a different book or check the file format.</p>
                    <button
                        type="button"
                        onClick={() => {
                            setError(null);
                            void loadBook();
                        }}
                        className="premium-error-button"
                    >
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    // ── Loading State ──
    if (!currentChapter) {
        return null;
    }

    // ── Main Reader ──
    return (
        <div ref={readerContainerRef} className={`premium-reader ${isFocusMode ? 'premium-reader--focus-mode' : ''}`}
            onClick={handleContainerClick}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            style={{ backgroundColor: 'var(--bg-primary)' }}
        >
            <ReaderTopBar
                bookId={bookId}
                title={metadata?.title || 'Loading...'}
                subtitle={metadata && metadata.total_chapters > 1
                    ? `Chapter ${currentIndex + 1} of ${metadata.total_chapters}`
                    : metadata?.author || 'MOBI'
                }
                progress={topBarProgress}
                format="mobi"
                onClose={handleClose}
                currentChapterIndex={currentIndex}
                onNavigateToChapter={(idx) => void loadChapter(idx)}
                centerExtra={
                    <button
                        type="button"
                        onClick={toggleDoodleMode}
                        className={`premium-control-button ${isDoodleMode ? 'premium-control-button--active' : ''}`}
                        aria-label="Toggle drawing mode"
                    >
                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                        </svg>
                    </button>
                }
                rightExtra={
                    <>
                        <ReaderTooltip content="Search in book">
                            <button
                                type="button"
                                onClick={() => toggleSidebar('search')}
                                className="premium-control-button"
                                aria-label="Search in book"
                            >
                                <Search className="premium-control-icon" />
                            </button>
                        </ReaderTooltip>

                        <ReaderTooltip content="Table of Contents">
                            <button
                                type="button"
                                onClick={() => toggleSidebar('toc')}
                                className="premium-control-button"
                                aria-label="Table of Contents"
                            >
                                <BookOpen className="premium-control-icon" />
                            </button>
                        </ReaderTooltip>

                        <button
                            type="button"
                            onClick={() => toggleSidebar('highlights')}
                            className="premium-control-button"
                            aria-label="Highlights & Notes"
                        >
                            <Highlighter className="premium-control-icon" />
                        </button>
                    </>
                }
            />

            {/* Reading Canvas */}
            <div
                ref={containerRef}
                className={`premium-reading-canvas ${isFocusMode ? 'premium-reading-canvas--focus-mode' : ''} ${isLoading ? 'opacity-50 pointer-events-none transition-opacity duration-300' : 'opacity-100 transition-opacity duration-300'} h-full overflow-y-auto`}
                style={{ scrollBehavior: 'smooth' }}
            >
                {isLoading && (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center backdrop-blur-sm" style={{ backgroundColor: 'var(--overlay-bg)' }}>
                        <Loader2 className="w-12 h-12 animate-spin mb-4" style={{ color: 'var(--loading-spinner)' }} />
                        <p className="font-medium" style={{ color: 'var(--text-secondary)' }}>Loading chapter...</p>
                    </div>
                )}

                <div className={`premium-content-container premium-content-container--${width}`}>
                    <div className="premium-chapter-page" data-chapter-index={currentIndex} style={{ height: 'auto', minHeight: '100%' }}>
                        <div
                            ref={contentRef}
                            className="premium-chapter-content"
                            style={{
                                fontFamily: resolveReadingFontCss(fontFamily),
                                fontSize: `${fontSize}px`,
                                lineHeight: lineHeight,
                            }}
                        />
                    </div>
                </div>
            </div>

            {/* Bottom Progress Bar */}
            <div className="premium-progress-bar">
                <div
                    className="premium-progress-bar-fill"
                    style={{ width: `${topBarProgress}%` }}
                />
            </div>

            {/* Floating Navigation Arrows */}
            {!isFocusMode && (
                <>
                    <button
                        type="button"
                        onClick={prevPage}
                        className="premium-nav-arrow premium-nav-arrow--left"
                        aria-label="Previous page"
                    >
                        <ChevronLeft className="premium-nav-icon" />
                    </button>
                    <button
                        type="button"
                        onClick={nextPage}
                        className="premium-nav-arrow premium-nav-arrow--right"
                        aria-label="Next page"
                    >
                        <ChevronRight className="premium-nav-icon" />
                    </button>
                </>
            )}

            {/* Sidebar */}
            <PremiumSidebar
                bookId={bookId}
                currentIndex={currentIndex}
                format="mobi"
                onNavigate={handleSidebarNavigate}
            />

            {/* Text Selection Toolbar */}
            <TextSelectionToolbar
                bookId={bookId}
                currentLocation={currentPageId}
            />

            {/* Rich Hover Annotation / Definition Tooltip */}
            <ReaderAnnotationTooltip />

            {/* Doodle */}
            <DoodleCanvas
                bookId={bookId}
                pageId={currentPageId}
                containerRef={containerRef}
            />
            {isDoodleMode && <DoodleToolbar />}
        </div>
    );
}
