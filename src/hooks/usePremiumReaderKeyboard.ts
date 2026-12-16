import { useEffect, useRef } from 'react';
import { useReaderUIStore, useReadingSettings } from '@/store/premiumReaderStore';
import { useDoodleStore } from '@/store/doodleStore';

export interface PremiumReaderKeyboardHandlers {
  onPrevChapter?: () => void;
  onNextChapter?: () => void;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onScrollUp?: () => void;
  onScrollDown?: () => void;
  onScrollTop?: () => void;
  onScrollBottom?: () => void;
  onToggleFullscreen?: () => void;
  onToggleBookmark?: () => void;
  onToggleMapHUD?: () => void;
  onToggleVocabModal?: () => void;
  onOpenQuickFind?: () => void;
  onToggleSettings?: () => void;
  isPaginatedOrTwoPage?: boolean;
  pageFlipEnabled?: boolean;
}

/**
 * Premium Reader Keyboard Shortcuts
 * 
 * Global shortcuts:
 * - Cmd/Ctrl + D: Toggle theme
 * - Cmd/Ctrl + +: Increase font size
 * - Cmd/Ctrl + -: Decrease font size
 * - Cmd/Ctrl + \: Cycle width (narrow → medium → wide → full)
 * - Cmd/Ctrl + F: Open In-Book Search
 * - f: Toggle focus mode (without Mod key)
 * - h: Toggle top bar visibility
 * - s: Toggle sidebar
 * - t: Open TOC sidebar
 * - b: Toggle bookmark at current position
 * - [ / ]: Previous / Next chapter
 * - Home / End: Scroll to top / bottom of chapter
 * - F11: Toggle OS fullscreen
 * - Escape: Close sidebar or exit focus mode
 * - ArrowLeft / Left: Previous Page (in paginated/page-flip/simple mode) or Previous Chapter (Cmd/Ctrl + ArrowLeft)
 * - ArrowRight / Right: Next Page (in paginated/page-flip/simple mode) or Next Chapter (Cmd/Ctrl + ArrowRight)
 * - ArrowUp / Up: Line scroll up (in vertical) or Previous Page (in paginated/2-page)
 * - ArrowDown / Down: Line scroll down (in vertical) or Next Page (in paginated/2-page)
 * - Space / PageDown: Next page / scroll down by screen
 * - Shift+Space / PageUp: Previous page / scroll up by screen
 */
export function usePremiumReaderKeyboard(handlers: PremiumReaderKeyboardHandlers = {}) {
  // Use a ref for handlers to avoid re-registering the event listener on every render
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isMod = e.metaKey || e.ctrlKey;

      // Ignore shortcuts when typing in inputs
      const target = e.target as HTMLElement;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) {
        return;
      }

      const key = e.key;

      // Cmd/Ctrl + D: Toggle theme
      if (isMod && key === 'd') {
        e.preventDefault();
        useReadingSettings.getState().toggleTheme();
        return;
      }

      // Cmd/Ctrl + =: Increase font size
      if (isMod && (key === '=' || key === '+')) {
        e.preventDefault();
        useReadingSettings.getState().increaseFontSize();
        return;
      }

      // Cmd/Ctrl + -: Decrease font size
      if (isMod && key === '-') {
        e.preventDefault();
        useReadingSettings.getState().decreaseFontSize();
        return;
      }

      // Cmd/Ctrl + \: Cycle width
      if (isMod && key === '\\') {
        e.preventDefault();
        useReadingSettings.getState().cycleWidth();
        return;
      }

      // Cmd/Ctrl + F: Quick In-Page Find (with fallback to Sidebar Search)
      if (isMod && (key === 'f' || key === 'F')) {
        e.preventDefault();
        if (handlersRef.current.onOpenQuickFind) {
          handlersRef.current.onOpenQuickFind();
        } else {
          useReaderUIStore.getState().setSidebarTab('search');
        }
        return;
      }

      // a / A: Toggle Reader Settings (without Mod key)
      if (!isMod && (key === 'a' || key === 'A')) {
        e.preventDefault();
        if (handlersRef.current.onToggleSettings) {
          handlersRef.current.onToggleSettings();
        } else {
          const ui = useReaderUIStore.getState();
          ui.setQuickSettingsOpen(!ui.isQuickSettingsOpen);
        }
        return;
      }

      // f: Toggle focus mode (without Mod key)
      if (!isMod && (key === 'f' || key === 'F')) {
        e.preventDefault();
        useReaderUIStore.getState().toggleFocusMode();
        return;
      }

      // b / B: Toggle bookmark (without Mod key)
      if (!isMod && (key === 'b' || key === 'B')) {
        e.preventDefault();
        handlersRef.current.onToggleBookmark?.();
        return;
      }

      // m / M: Toggle Book Map & Cartography HUD (without Mod key)
      if (!isMod && (key === 'm' || key === 'M')) {
        e.preventDefault();
        handlersRef.current.onToggleMapHUD?.();
        return;
      }

      // v / V: Toggle Vocabulary Deck & Spaced Repetition Review (without Mod key)
      if (!isMod && (key === 'v' || key === 'V')) {
        e.preventDefault();
        handlersRef.current.onToggleVocabModal?.();
        return;
      }

      // d / D: Toggle drawing/doodle mode (without Mod key)
      if (!isMod && (key === 'd' || key === 'D')) {
        e.preventDefault();
        useDoodleStore.getState().toggleDoodleMode();
        return;
      }

      // [ : Previous Chapter
      if (key === '[') {
        e.preventDefault();
        handlersRef.current.onPrevChapter?.();
        return;
      }

      // ] : Next Chapter
      if (key === ']') {
        e.preventDefault();
        handlersRef.current.onNextChapter?.();
        return;
      }

      // Home: Scroll to top of chapter
      if (key === 'Home') {
        e.preventDefault();
        handlersRef.current.onScrollTop?.();
        return;
      }

      // End: Scroll to bottom of chapter
      if (key === 'End') {
        e.preventDefault();
        handlersRef.current.onScrollBottom?.();
        return;
      }

      // F11: Toggle Fullscreen
      if (key === 'F11') {
        e.preventDefault();
        handlersRef.current.onToggleFullscreen?.();
        return;
      }

      // h: Toggle top bar visibility
      if (key === 'h' || key === 'H') {
        e.preventDefault();
        const state = useReaderUIStore.getState();
        state.setTopBarVisible(!state.isTopBarVisible);
        return;
      }

      // s: Toggle sidebar
      if (key === 's' || key === 'S') {
        e.preventDefault();
        useReaderUIStore.getState().toggleSidebar();
        return;
      }

      // t: Open TOC sidebar
      if (key === 't' || key === 'T') {
        e.preventDefault();
        useReaderUIStore.getState().setSidebarTab('toc');
        return;
      }

      // Escape: Close quick find, quick settings, sidebar, or exit focus mode
      if (key === 'Escape') {
        e.preventDefault();
        const state = useReaderUIStore.getState();
        if (state.isQuickFindOpen) {
          state.setQuickFindOpen(false);
        } else if (state.isQuickSettingsOpen) {
          state.setQuickSettingsOpen(false);
        } else if (state.isSidebarOpen) {
          state.closeSidebar();
        } else if (state.isFocusMode) {
          state.toggleFocusMode();
        }
        return;
      }

      // ArrowLeft / Left: Previous Page in paginated/2-page or page-flip mode, or Previous Chapter (Cmd/Ctrl + ArrowLeft)
      if (key === 'ArrowLeft' || key === 'Left') {
        e.preventDefault();
        if (isMod) {
          handlersRef.current.onPrevChapter?.();
        } else if (handlersRef.current.isPaginatedOrTwoPage || handlersRef.current.pageFlipEnabled) {
          handlersRef.current.onPrevPage?.();
        } else {
          // Simple/scroll mode: navigate chapter directly if available, or fall back to prev page
          if (handlersRef.current.onPrevChapter) {
            handlersRef.current.onPrevChapter();
          } else {
            handlersRef.current.onPrevPage?.();
          }
        }
        return;
      }

      // ArrowRight / Right: Next Page in paginated/2-page or page-flip mode, or Next Chapter (Cmd/Ctrl + ArrowRight)
      if (key === 'ArrowRight' || key === 'Right') {
        e.preventDefault();
        if (isMod) {
          handlersRef.current.onNextChapter?.();
        } else if (handlersRef.current.isPaginatedOrTwoPage || handlersRef.current.pageFlipEnabled) {
          handlersRef.current.onNextPage?.();
        } else {
          // Simple/scroll mode: navigate chapter directly if available, or fall back to next page
          if (handlersRef.current.onNextChapter) {
            handlersRef.current.onNextChapter();
          } else {
            handlersRef.current.onNextPage?.();
          }
        }
        return;
      }

      // ArrowUp / Up: Scroll line up in vertical mode, or Previous Page in 2-page/paginated mode
      if (key === 'ArrowUp' || key === 'Up') {
        e.preventDefault();
        if (handlersRef.current.isPaginatedOrTwoPage) {
          handlersRef.current.onPrevPage?.();
        } else if (handlersRef.current.onScrollUp) {
          handlersRef.current.onScrollUp();
        } else {
          handlersRef.current.onPrevPage?.();
        }
        return;
      }

      // ArrowDown / Down: Scroll line down in vertical mode, or Next Page in 2-page/paginated mode
      if (key === 'ArrowDown' || key === 'Down') {
        e.preventDefault();
        if (handlersRef.current.isPaginatedOrTwoPage) {
          handlersRef.current.onNextPage?.();
        } else if (handlersRef.current.onScrollDown) {
          handlersRef.current.onScrollDown();
        } else {
          handlersRef.current.onNextPage?.();
        }
        return;
      }

      // Shift+Space / PageUp: Previous Page / Scroll up by screen (must be checked BEFORE Space)
      if ((key === ' ' && e.shiftKey) || key === 'PageUp') {
        e.preventDefault();
        handlersRef.current.onPrevPage?.();
        return;
      }

      // Space / PageDown: Next Page / Scroll down by screen
      if (key === ' ' || key === 'PageDown') {
        e.preventDefault();
        handlersRef.current.onNextPage?.();
        return;
      }
    };

    // Use window listener for better global coverage
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}
