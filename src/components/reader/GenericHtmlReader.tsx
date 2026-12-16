import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { api, isAndroid } from '@/lib/tauri';
import type { BookMetadata } from '@/lib/tauri';
import { ChevronLeft, ChevronRight, Loader2, AlertCircle } from '@/components/icons';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import { useReadingSettings, useReaderUIStore } from '@/store/premiumReaderStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useToastStore } from '@/store/toastStore';
import { usePremiumReaderKeyboard } from '@/hooks/usePremiumReaderKeyboard';
import { useReaderAutoHide } from '@/hooks/useReaderAutoHide';
import { useReaderTheme } from '@/hooks/useReaderTheme';
import { useReadingSession } from '@/hooks/useReadingSession';
import { ReaderTopBar } from './ReaderTopBar';
import { BookSkeletonLoading } from './BookSkeletonLoading';
import { triggerHaptic } from '@/lib/haptics';
import type { ReaderFormat } from './ReaderSettings';
import type { ReaderContent } from './readerContent';
import { PremiumSidebar } from './PremiumSidebar';
import { TextSelectionToolbar } from './TextSelectionToolbar';
import { ReaderAnnotationTooltip } from './ReaderAnnotationTooltip';
import { isSelectionOrNoteActive, isTouchOnSelectionOrModal } from '@/lib/selectionLock';
import { TTSControlBar } from './TTSControlBar';
import { DoodleCanvas } from './DoodleCanvas';
import { DoodleToolbar } from './DoodleToolbar';
import { useDoodleStore } from '@/store/doodleStore';
import { sanitizeBookContent } from '@/lib/sanitize';
import { applyHighlightsToDOM, scrollToAnnotationMark } from '@/lib/highlightAnnotations';
import { waitForStableReaderLayout } from './PremiumEpubReader';
import { scrollCanvasToSearchTerm } from '@/lib/sceneHighlight';
import { handleExternalLinkClick } from '@/lib/externalLinks';
import { resolveReadingFontCss } from '@/lib/readingFonts';
import { BookOpen, Highlighter, Search } from '@/components/icons';
import { ReaderTooltip } from './ReaderTooltip';
import '@/styles/premium-reader.css';

interface GenericHtmlReaderProps {
    bookPath: string;
    bookId: number;
    format: ReaderFormat;
    readerContent?: ReaderContent | null;
    onClose: () => void;
}

type SidebarNavigateHandler = (chapterIndex: number, searchTerm?: string | null) => void;

export function GenericHtmlReader({ bookPath, bookId, format, readerContent, onClose }: GenericHtmlReaderProps) {
    // ponytail: page-flip is NOT wired for HTML-rendered formats. PageFlipEngine
    // assumes epubjs CFI-based chapter navigation and needs a refactor to accept
    // arbitrary HTML chapters (the GenericHtmlReader chapter model). Out of scope
    // for this slice — settings for these formats expose layout but not page
    // transitions (see readerCapabilities.ts).
    const { isFocusMode } = useReaderAutoHide();
    const toggleSidebar = useReaderUIStore(state => state.toggleSidebar);
    const { theme, fontSize, fontFamily, lineHeight, width } = useReadingSettings();
    const autoAdvance = usePreferencesStore(state => state.preferences?.tts?.autoAdvance ?? true);

    const isDoodleMode = useDoodleStore(state => state.isDoodleMode);
    const toggleDoodleMode = useDoodleStore(state => state.toggleDoodleMode);
    const setActivePage = useDoodleStore(state => state.setActivePage);

    useReadingSession(bookId);

    const [metadata, setMetadata] = useState<BookMetadata | null>(null);
    const [content, setContent] = useState<string>('');
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [progressPercentage, setProgressPercentage] = useState(0);

    const [currentChapter, setCurrentChapter] = useState(0);
    const [totalChapters, setTotalChapters] = useState(1);

    const containerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const readerContainerRef = useRef<HTMLDivElement>(null);
    const saveProgressTimerRef = useRef<number | null>(null);

    // Guards against open/close churn: the bookId this mount already attempted
    // to load, plus a monotonic token so stale chapter responses (rapid chapter
    // changes) are discarded.
    const loadedBookIdRef = useRef<number | null>(null);
    const chapterRequestRef = useRef(0);
    const lastAnnotatedContentRef = useRef<string | null>(null);
    const flushProgressNowRef = useRef<() => void>(() => {});
    const hasShownResumeToastRef = useRef(false);

    const isMobiFamilyFormat = format === 'mobi' || format === 'azw' || format === 'azw3';
    const locationPrefix = isMobiFamilyFormat ? 'mobi' : 'generic';
    const progressPrefix = `${locationPrefix}-progress-`;
    const supportedProgressPrefixes = useMemo(
        () => [progressPrefix, `${format}-progress-`, 'mobi-progress-', 'generic-progress-'],
        [progressPrefix, format]
    );
    const sanitizedContent = useMemo(() => sanitizeBookContent(content), [content]);

    // Keep the doodle layer scoped to the active chapter.
    useEffect(() => {
        setActivePage(`${locationPrefix}-chapter-${currentChapter}`);
    }, [locationPrefix, currentChapter, setActivePage]);

    useEffect(() => {
        if (contentRef.current) {
            contentRef.current.innerHTML = sanitizedContent;
        }
    }, [sanitizedContent]);

    // ── Reader Theme ──
    useReaderTheme(readerContainerRef, theme);

    const restoreProgress = useCallback(async () => {
        if (!containerRef.current) return;
        try {
            const savedProgress = await api.getReadingProgress(bookId);
            if (!savedProgress) return;

            let targetTop: number | null = null;

            // Try CFI-based restore first (precise scroll position)
            const cfi = savedProgress.cfiLocation;
            if (cfi) {
                const cfiMatch = cfi.match(/^epubcfi\(\/0\/(\d+)!\/scroll\/([\d.]+)\)$/);
                if (cfiMatch) {
                    const scrollRatio = parseFloat(cfiMatch[2]);
                    if (!Number.isNaN(scrollRatio) && scrollRatio > 0) {
                        const { scrollHeight, clientHeight } = containerRef.current;
                        const maxScroll = scrollHeight - clientHeight;
                        targetTop = Math.round(scrollRatio * maxScroll);
                    }
                }
            }

            // Fallback to legacy percentage-based location
            if (targetTop === null && savedProgress.currentLocation) {
                const loc = savedProgress.currentLocation;
                if (supportedProgressPrefixes.some(prefix => loc.startsWith(prefix))) {
                    const pctMatch = loc.match(/(?:[a-z0-9]+)-progress-([\d.]+)-ch/i);
                    if (pctMatch) {
                        const pct = parseFloat(pctMatch[1]);
                        if (!Number.isNaN(pct) && pct > 0) {
                            const { scrollHeight, clientHeight } = containerRef.current;
                            const maxScroll = scrollHeight - clientHeight;
                            targetTop = Math.round((pct / 100) * maxScroll);
                        }
                    }
                }
            }

            if (targetTop !== null && targetTop > 0 && !hasShownResumeToastRef.current) {
                hasShownResumeToastRef.current = true;
                containerRef.current.scrollTo({ top: targetTop, behavior: 'auto' });
                useToastStore.getState().addToast({
                    id: 'resume-reading',
                    title: 'Resuming reading',
                    description: `Restored to previous position`,
                    variant: 'info',
                    duration: 3000,
                });
            }
        } catch {
            // Silently ignore - start from top
        }
    }, [bookId, supportedProgressPrefixes]);

    const loadBook = useCallback(async () => {
        // Never re-open a book this mount already loaded (success or failure) —
        // effect identity churn used to close + reopen the renderer on every
        // chapter navigation, causing flicker and "Book N not opened" errors.
        if (loadedBookIdRef.current === bookId) return;
        loadedBookIdRef.current = bookId;

        const requestToken = ++chapterRequestRef.current;
        try {
            setIsLoading(true);
            setError(null);

            logger.debug(`[GenericHtmlReader] Opening book:`, bookId, bookPath, format);

            const bookMetadata = await api.openBookRenderer(bookId, bookPath, format);
            setMetadata(bookMetadata);
            setTotalChapters(bookMetadata.total_chapters);

            let initialChapter = 0;
            try {
                const savedProgress = await api.getReadingProgress(bookId);
                if (savedProgress?.currentLocation && supportedProgressPrefixes.some(prefix => savedProgress.currentLocation.startsWith(prefix))) {
                    const match = savedProgress.currentLocation.match(/-ch(\d+)$/);
                    if (match) {
                        const parsed = parseInt(match[1], 10);
                        if (!Number.isNaN(parsed) && parsed >= 0 && parsed < bookMetadata.total_chapters) {
                            initialChapter = parsed;
                        }
                    }
                }
            } catch {
                // Ignore — progress restoration is best-effort
            }

            setCurrentChapter(initialChapter);

            const chapter = await api.getBookChapter(bookId, initialChapter);
            if (requestToken !== chapterRequestRef.current) return; // superseded by a newer chapter request
            setContent(chapter.content);

            setIsLoading(false);

            // Restore scroll progress after stable layout (fonts/images/columns
            // settled) instead of a blind timer against a moving layout.
            window.setTimeout(() => {
                void (async () => {
                    await waitForStableReaderLayout(containerRef.current);
                    await restoreProgress();
                })();
            }, 150);

        } catch (err) {
            logger.error('[GenericHtmlReader] Error loading book:', err);
            setError(getErrorMessage(err) || `Failed to load ${format.toUpperCase()} file`);
            setIsLoading(false);
        }
    }, [bookId, bookPath, format, supportedProgressPrefixes, restoreProgress]);

    const flushProgressNow = useCallback(() => {
        if (!containerRef.current) return;

        const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
        const maxScroll = scrollHeight - clientHeight;
        const progressPercent = maxScroll > 0 ? (scrollTop / maxScroll) * 100 : 100;
        const scrollRatio = maxScroll > 0 ? scrollTop / maxScroll : 0;
        const cfi = `epubcfi(/0/${currentChapter}!/scroll/${scrollRatio.toFixed(6)})`;

        api.saveReadingProgress(
            bookId,
            `${progressPrefix}${progressPercent.toFixed(4)}-ch${currentChapter}`,
            progressPercent,
            currentChapter + 1,
            totalChapters,
            cfi
        ).catch(e => logger.error('[GenericHtmlReader] Error saving progress:', e));
    }, [bookId, currentChapter, progressPrefix, totalChapters]);

    // Keep the latest flushProgressNow reachable from the mount effect's cleanup
    // without listing it in the deps — its identity changes on every chapter
    // navigation, and re-running this effect used to close + reopen the book
    // renderer mid-read (the flicker / error loop).
    useEffect(() => {
        flushProgressNowRef.current = flushProgressNow;
    }, [flushProgressNow]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        loadBook();
        return () => {
            if (saveProgressTimerRef.current) {
                clearTimeout(saveProgressTimerRef.current);
                saveProgressTimerRef.current = null;
            }
            flushProgressNowRef.current();
            // Cleanup
            api.closeBookRenderer(bookId).catch(logger.error);
            loadedBookIdRef.current = null;
        };
        // flushProgressNow intentionally excluded — see the ref sync effect above.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loadBook, bookId]);

    const handleClose = useCallback(() => {
        if (saveProgressTimerRef.current) {
            clearTimeout(saveProgressTimerRef.current);
            saveProgressTimerRef.current = null;
        }
        flushProgressNow();
        onClose();
    }, [flushProgressNow, onClose]);

    const goToChapter = useCallback(async (index: number, searchTerm?: string | null) => {
        if (index < 0 || index >= totalChapters) return;

        // If jumping to a scene in the current chapter, scroll immediately
        if (index === currentChapter && searchTerm?.trim()) {
            if (containerRef.current) {
                scrollCanvasToSearchTerm(containerRef.current, searchTerm, { searchRoot: contentRef.current || undefined });
            }
        }

        const requestToken = ++chapterRequestRef.current;
        try {
            const chapter = await api.getBookChapter(bookId, index);
            if (requestToken !== chapterRequestRef.current) return; // stale response — discard
            setContent(chapter.content);
            setCurrentChapter(index);

            // If not searching for a scene, scroll to top of new chapter
            if (!searchTerm?.trim() && containerRef.current) {
                containerRef.current.scrollTo({ top: 0, behavior: 'auto' });
            }

            if (searchTerm?.trim()) {
                let attempts = 0;
                const tryScroll = () => {
                    if (!containerRef.current) return;
                    const scrolled = scrollCanvasToSearchTerm(containerRef.current, searchTerm, { searchRoot: contentRef.current || undefined });
                    if (!scrolled && attempts < 20) {
                        attempts++;
                        setTimeout(tryScroll, 50);
                    }
                };
                setTimeout(tryScroll, 60);
            }
        } catch (err) {
            logger.error('[GenericHtmlReader] Error loading chapter:', err);
        }
    }, [bookId, currentChapter, totalChapters]);

    const nextChapter = useCallback(() => {
        void goToChapter(currentChapter + 1);
    }, [goToChapter, currentChapter]);

    const prevChapter = useCallback(() => {
        void goToChapter(currentChapter - 1);
    }, [goToChapter, currentChapter]);

    // Setup scroll event listener for continuous progress tracking
    const handleScroll = useCallback(() => {
        if (!containerRef.current || !contentRef.current) return;

        const { scrollTop, scrollHeight, clientHeight } = containerRef.current;

        // Calculate continuous progress percentage against the total height of the DOM
        const maxScroll = scrollHeight - clientHeight;
        const percent = maxScroll > 0 ? (scrollTop / maxScroll) * 100 : 100;

        setProgressPercentage(percent);
    }, []);

    // Debounced scroll listener to save backend state every 2 seconds after user stops scrolling
    useEffect(() => {
        const debouncedSave = () => {
            if (!containerRef.current || !contentRef.current) return;
            const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
            const maxScroll = scrollHeight - clientHeight;
            const progressPercent = maxScroll > 0 ? (scrollTop / maxScroll) * 100 : 100;

            // Save as a percentage (0-100) so progress survives font/window resizes
            const scrollRatio = maxScroll > 0 ? scrollTop / maxScroll : 0;
            const cfi = `epubcfi(/0/${currentChapter}!/scroll/${scrollRatio.toFixed(6)})`;
            api.saveReadingProgress(
                bookId,
                `${progressPrefix}${progressPercent.toFixed(4)}-ch${currentChapter}`,
                progressPercent,
                currentChapter + 1,
                totalChapters,
                cfi
            ).catch(e => logger.error('[GenericHtmlReader] Error saving progress:', e));
        };

        const scrollElement = containerRef.current;
        if (scrollElement) {
            const listener = () => {
                handleScroll();
                if (saveProgressTimerRef.current) {
                    clearTimeout(saveProgressTimerRef.current);
                }
                saveProgressTimerRef.current = window.setTimeout(debouncedSave, 2000);
            };
            scrollElement.addEventListener('scroll', listener);
            return () => {
                scrollElement.removeEventListener('scroll', listener);
                if (saveProgressTimerRef.current) {
                    clearTimeout(saveProgressTimerRef.current);
                    saveProgressTimerRef.current = null;
                }
            };
        }
    }, [handleScroll, bookId, currentChapter, totalChapters, progressPrefix]);

    // ────────────────────────────────────────────────────────────
    // ANNOTATION HIGHLIGHTS — render saved highlights into DOM
    // ────────────────────────────────────────────────────────────
    useEffect(() => {
        if (!content || isLoading) return;

        // Skip when only currentChapter changed but the rendered content is
        // identical — re-walking the DOM 80ms after every navigation churned
        // the chapter and caused visible flicker. Highlights only need
        // re-applying when the content actually changes.
        if (lastAnnotatedContentRef.current === content) return;
        lastAnnotatedContentRef.current = content;

        let cancelled = false;

        const applyAnnotationsNow = async () => {
            const container = contentRef.current || containerRef.current;
            if (!container) return;

            try {
                const annotations = await api.getAnnotations(bookId);
                const chapterLocations = new Set([
                    `generic-chapter-${currentChapter}`,
                    `mobi-chapter-${currentChapter}`,
                    `${locationPrefix}-chapter-${currentChapter}`,
                    `${format}-chapter-${currentChapter}`,
                ]);
                const chapterAnnotations = annotations.filter(
                    (a) => chapterLocations.has(a.location)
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
                // Silently ignore — highlights are non-critical
            }
        };

        const timerId = window.setTimeout(applyAnnotationsNow, 60);

        const handleAnnotationChanged = () => {
            window.setTimeout(applyAnnotationsNow, 50);
        };
        window.addEventListener('annotation-changed', handleAnnotationChanged);

        return () => {
            cancelled = true;
            window.clearTimeout(timerId);
            window.removeEventListener('annotation-changed', handleAnnotationChanged);
        };
    }, [content, bookId, isLoading, currentChapter, locationPrefix, format]);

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
                const chapterLocations = new Set([
                    `generic-chapter-${currentChapter}`,
                    `mobi-chapter-${currentChapter}`,
                    `${locationPrefix}-chapter-${currentChapter}`,
                    `${format}-chapter-${currentChapter}`,
                ]);
                const chapterAnnotations = annotations.filter(
                    (a) => chapterLocations.has(a.location)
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
    }, [pendingAnnotationId, currentChapter, isLoading, bookId, locationPrefix, format]);

    // Keyboard navigation matching Premium UI
    const nextPage = useCallback(() => {
        if (containerRef.current) {
            const { clientHeight } = containerRef.current;
            containerRef.current.scrollBy({ top: clientHeight * 0.85, behavior: 'smooth' });
        }
    }, []);

    const prevPage = useCallback(() => {
        if (containerRef.current) {
            const { clientHeight } = containerRef.current;
            containerRef.current.scrollBy({ top: -clientHeight * 0.85, behavior: 'smooth' });
        }
    }, []);

    // ── Touch / Click handlers ──
    // IMPORTANT: these refs and callbacks MUST stay above the early returns
    // so that the hook call count is stable between renders (Rules of Hooks).
    const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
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
        if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(target)) {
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
            if (dx < 0 && currentChapter < totalChapters - 1) {
                nextChapter();
            } else if (dx > 0 && currentChapter > 0) {
                prevChapter();
            }
            return;
        }

        // Single Tap (< 350ms, |dx| < 20, |dy| < 20)
        if (dt < 350 && Math.abs(dx) < 20 && Math.abs(dy) < 20) {
            const windowWidth = window.innerWidth;
            const tapX = touchEnd.clientX;
            const tapRatio = windowWidth > 0 ? tapX / windowWidth : 0.5;

            if (tapRatio < 0.25 && currentChapter > 0) {
                lastTouchNavigationRef.current = Date.now();
                triggerHaptic(10);
                prevChapter();
            } else if (tapRatio > 0.75 && currentChapter < totalChapters - 1) {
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
    }, [currentChapter, totalChapters, nextChapter, prevChapter]);

    const handleContainerClick = useCallback((e: React.MouseEvent) => {
        if (isSelectionOrNoteActive()) return;
        const target = e.target as Element;
        if (e.defaultPrevented || !target || typeof target.closest !== 'function') return;
        if (isTouchOnSelectionOrModal(target) || target.closest('a') || target.closest('button') || target.closest('.premium-top-bar') || target.closest('.premium-sidebar') || target.closest('.text-selection-toolbar')) {
            return;
        }
        if (Date.now() - lastTouchNavigationRef.current < 400) return;

        triggerHaptic(10);
        const uiStore = useReaderUIStore.getState();
        if (uiStore.isSidebarOpen) {
            uiStore.closeSidebar();
        } else {
            uiStore.setTopBarVisible(!uiStore.isTopBarVisible);
        }
    }, []);

    usePremiumReaderKeyboard({
        onPrevChapter: prevChapter,
        onNextChapter: nextChapter,
        onPrevPage: prevPage,
        onNextPage: nextPage,
    });

    if (error) {
        return (
            <div className="premium-reader premium-reader--error">
                <div className="premium-error-container">
                    <AlertCircle className="premium-error-icon" />
                    <p className="premium-error-title">{error}</p>
                    <p className="premium-error-subtitle">Try opening a different book or check the file format.</p>
                </div>
            </div>
        );
    }

    if (!content) {
        return null;
    }

    const handleContainerDoubleClick = (e: React.MouseEvent) => {
        if (isSelectionOrNoteActive()) return;
        const target = e.target as Element;
        if (e.defaultPrevented || !target || typeof target.closest !== 'function') return;
        if (isTouchOnSelectionOrModal(target) || target.closest('a') || target.closest('button') || target.closest('.premium-top-bar') || target.closest('.premium-sidebar') || target.closest('.text-selection-toolbar')) {
            return;
        }

        const uiStore = useReaderUIStore.getState();
        const newState = !uiStore.isTopBarVisible;
        uiStore.setTopBarVisible(newState);
        if (newState && !uiStore.isSidebarOpen) {
            uiStore.toggleSidebar();
        } else if (!newState && uiStore.isSidebarOpen) {
            uiStore.closeSidebar();
        }
    };

    return (
        <div ref={readerContainerRef} className={`premium-reader ${isFocusMode ? 'premium-reader--focus-mode' : ''}`}
            onClick={handleContainerClick}
            onDoubleClick={handleContainerDoubleClick}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
            style={{
                backgroundColor: 'var(--bg-primary)',
            }}
        >
            {/* Auto-hide Top Bar */}
            <ReaderTopBar
                bookId={bookId}
                title={metadata?.title || readerContent?.title || 'Loading...'}
                subtitle={totalChapters > 1 ? `Chapter ${currentChapter + 1} / ${totalChapters}` : `${format.toUpperCase()} Render`}
                progress={progressPercentage}
                format={format}
                onClose={handleClose}
                currentChapterIndex={currentChapter}
                onNavigateToChapter={(idx) => void goToChapter(idx)}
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
                    </>
                }
            />

            {/* Reading Canvas */}
            <div
                ref={containerRef}
                className={`premium-reading-canvas ${isFocusMode ? 'premium-reading-canvas--focus-mode' : ''} h-full overflow-y-auto ${isLoading ? 'opacity-50 pointer-events-none transition-opacity duration-300' : 'opacity-100 transition-opacity duration-300'}`}
                style={{ scrollBehavior: 'smooth' }}
            >
                <div className={`premium-content-container premium-content-container--${width}`}>
                    <div className="premium-chapter-page" data-chapter-index={currentChapter} style={{ height: 'auto', minHeight: '100%' }}>
                        <div
                            ref={contentRef}
                            onClick={(e) => {
                                // External links (http/https/mailto) → system
                                // browser; internal links (anchors, relative
                                // chapter links) bubble on untouched so the
                                // existing double-click handler still works.
                                handleExternalLinkClick(e.nativeEvent, contentRef.current);
                            }}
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
                    style={{ width: `${progressPercentage}%` }}
                />
            </div>

            {/* Floating Navigation Arrows */}
            {!isFocusMode && (
                <>
                    <button type="button" onClick={prevPage} className="premium-nav-arrow premium-nav-arrow--left">
                        <ChevronLeft className="premium-nav-icon" />
                    </button>
                    <button type="button" onClick={nextPage} className="premium-nav-arrow premium-nav-arrow--right">
                        <ChevronRight className="premium-nav-icon" />
                    </button>
                </>
            )}

            {/* Sidebar (bookmarks, highlights, notes, search) */}
            <PremiumSidebar
                bookId={bookId}
                currentIndex={currentChapter}
                format={format}
                onNavigate={(totalChapters > 1
                    ? goToChapter
                    : (() => { /* no navigation needed */ })) as SidebarNavigateHandler}
            />

            {/* Doodle Canvas Overlay (mirrors PremiumEpubReader/PdfReader) */}
            <DoodleCanvas
                bookId={bookId}
                pageId={`${locationPrefix}-chapter-${currentChapter}`}
                containerRef={containerRef}
            />

            {/* Doodle Toolbar (floating, only when active) */}
            {isDoodleMode && <DoodleToolbar />}

            {/* Text Selection Toolbar */}
            {!isDoodleMode && (
                <TextSelectionToolbar
                    bookId={bookId}
                    currentLocation={`${locationPrefix}-chapter-${currentChapter}`}
                />
            )}

            {/* Rich Hover Annotation / Definition Tooltip */}
            <ReaderAnnotationTooltip />

            {/* TTS Audiobook UI (mirrors PremiumEpubReader) */}
            <TTSControlBar
                contentRef={contentRef}
                onChapterEnd={() => {
                    if (autoAdvance && currentChapter < totalChapters - 1) {
                        goToChapter(currentChapter + 1);
                    }
                }}
                contentKey={currentChapter}
            />

        </div>
    );
}
