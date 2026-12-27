import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Highlighter, StickyNote, X, Volume2, ChevronDown, Copy, MoreVertical, Search, Share2, ArrowLeft, BookOpen, Check } from '@/components/icons';
import { cn } from '@/lib/utils';
import { api, isAndroid } from '@/lib/tauri';
import type { AnnotationCategory, DictionaryResponse, TranslationResponse } from '@/lib/tauri';
import { notifyAnnotationsChanged } from '@/lib/annotationEvents';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/errors';
import { useToastStore } from '@/store/toastStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { ttsEngine, TTSEngine } from '@/lib/ttsEngine';
import { TranslationPopup } from './TranslationPopup';
import { AICopilotPopup } from './AICopilotPopup';
import { ReaderTooltip } from './ReaderTooltip';
import { Brain, Star, HelpCircle, Quote, Link2, Tag, Bookmark, Lightbulb } from 'lucide-react';
import { useTTS } from '@/hooks/useTTS';
import { useReadingSettings, READER_THEME_COLORS, applyReaderThemeToElement, removeReaderThemeFromElement } from '@/store/premiumReaderStore';
import { hapticTick } from '@/lib/haptics';
import { useAIStore } from '@/store/aiStore';

interface TextSelectionToolbarProps {
  bookId: number;
  /** Current reading location string (e.g. "chapter_3:scroll_0.5") for annotation storage */
  currentLocation: string;
}

interface ToolbarPosition {
  x: number;
  y: number;
}

function buildTextRangeAnchor(selection: Selection): string | undefined {
  if (selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as Element
    : range.startContainer.parentElement;
  const chapterEl = startElement?.closest('[data-chapter-index]');
  if (!chapterEl || !chapterEl.contains(range.endContainer)) return undefined;

  try {
    const beforeStart = document.createRange();
    beforeStart.selectNodeContents(chapterEl);
    beforeStart.setEnd(range.startContainer, range.startOffset);
    const beforeEnd = document.createRange();
    beforeEnd.selectNodeContents(chapterEl);
    beforeEnd.setEnd(range.endContainer, range.endOffset);
    return JSON.stringify({
      version: 1,
      chapterIndex: chapterEl.getAttribute('data-chapter-index'),
      start: beforeStart.toString().length,
      end: beforeEnd.toString().length,
    });
  } catch {
    return undefined;
  }
}

export interface HighlightPreset {
  name: string;
  value: string;
  defaultLabel: string;
}

export const DEFAULT_HIGHLIGHT_PRESETS: HighlightPreset[] = [
  { name: 'Yellow', value: '#fbbf24', defaultLabel: 'Important' },
  { name: 'Green', value: '#34d399', defaultLabel: 'Quote' },
  { name: 'Blue', value: '#60a5fa', defaultLabel: 'Research' },
  { name: 'Purple', value: '#a78bfa', defaultLabel: 'Vocabulary' },
  { name: 'Pink', value: '#f472b6', defaultLabel: 'Idea' },
  { name: 'Orange', value: '#fb923c', defaultLabel: 'Review' },
  { name: 'Red', value: '#f87171', defaultLabel: 'Critical' },
  { name: 'Teal', value: '#2dd4bf', defaultLabel: 'Reference' },
];

function getCategoryIconComponent(categoryName: string, iconName?: string) {
  const lower = categoryName.toLowerCase();
  if (lower.includes('important') || iconName === 'star') return Star;
  if (lower.includes('question') || iconName === 'help-circle') return HelpCircle;
  if (lower.includes('vocab') || iconName === 'book-open') return BookOpen;
  if (lower.includes('quote') || iconName === 'quote') return Quote;
  if (lower.includes('reference') || iconName === 'link') return Link2;
  if (lower.includes('idea') || lower.includes('thought') || iconName === 'lightbulb') return Lightbulb;
  if (lower.includes('bookmark') || iconName === 'bookmark') return Bookmark;
  return Tag;
}

/**
 * Floating toolbar that appears when the user selects text inside the reader.
 * Provides: Copy, Highlight, Add Note, Bookmark actions.
 */
export function TextSelectionToolbar({ bookId, currentLocation }: TextSelectionToolbarProps) {
  const [isVisible, setIsVisible] = useState(false);
  const [position, setPosition] = useState<ToolbarPosition>({ x: 0, y: 0 });
  const [selectedText, setSelectedText] = useState('');
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | undefined>(undefined);
  const [categories, setCategories] = useState<AnnotationCategory[]>([]);
  const [showTranslation, setShowTranslation] = useState(false);
  const [showAICopilot, setShowAICopilot] = useState(false);
  const isModal = showNoteInput || showTranslation;
  // Both tabs share the popup. Only the latest request may change its state.
  const lookupId = useRef(0);
  const translationClientCache = useRef<{key: string; result: TranslationResponse} | null>(null);
  const dictionaryClientCache = useRef<{key: string; result: DictionaryResponse} | null>(null);
  const [translationMode, setTranslationMode] = useState<'translate' | 'define'>('translate');
  const [translationLoading, setTranslationLoading] = useState(false);
  const [dictionaryResult, setDictionaryResult] = useState<DictionaryResponse | null>(null);
  const [translationResult, setTranslationResult] = useState<TranslationResponse | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [highlightLabels, setHighlightLabels] = useState<Record<string, string>>(() => {
    try {
      const saved = localStorage.getItem('shiori-highlight-labels');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const toolbarRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const toolbar = toolbarRef.current;
    if (!isAndroid || !isModal || !viewport || !toolbar) return;
    const syncViewport = () => {
      toolbar.style.setProperty('--sheet-height', viewport.height + 'px');
      toolbar.style.setProperty('--sheet-offset', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
    };
    syncViewport();
    viewport.addEventListener('resize', syncViewport);
    viewport.addEventListener('scroll', syncViewport);
    return () => {
      viewport.removeEventListener('resize', syncViewport);
      viewport.removeEventListener('scroll', syncViewport);
    };
  }, [isModal]);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const selectionAnchorRef = useRef<string | undefined>(undefined);

  // Apply the READER theme to the portaled toolbar (and its child translate /
  // define / note / category popups) so they match the reading palette. Portals
  // mount at document.body — outside the reader container — so without this they
  // inherit the app theme's vars from <body> instead of the reader's.
  const readerTheme = useReadingSettings((s) => s.theme);
  const aiEnabled = useAIStore((s) => s.enabled);
  useEffect(() => {
    const el = toolbarRef.current;
    if (!isVisible || !el) return;
    applyReaderThemeToElement(el, readerTheme || 'paper');
    // No cleanup: the toolbar unmounts with `isVisible`, so removal is handled
    // by the unmount-only effect below and re-applies just overwrite.
  }, [isVisible, readerTheme]);

  useEffect(() => () => {
    const el = toolbarRef.current;
    if (el) removeReaderThemeFromElement(el);
  }, []);
  
  // useTTS hook for "Aloud": contentRef points at the element containing the
  // selected text (snapshotted in handleSelectionChange) so sentence
  // highlighting / stop-cleanup target real reader content, not a dummy node.
  const selectionContainerRef = useRef<HTMLElement | null>(null);
  const { speakText, stop: stopSpeaking, state: ttsState } = useTTS({ contentRef: selectionContainerRef });

  const [isExpanded, setIsExpanded] = useState(true);
  const [toolbarBaseActions, setToolbarBaseActions] = useState<string[]>(['highlight', 'note', 'translate']);

  useEffect(() => {
    const saved = localStorage.getItem('shiori-toolbar-actions');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setToolbarBaseActions(parsed);
        }
      } catch (e) {
        logger.error('Failed to parse toolbar actions from localStorage', e);
      }
    }
  }, []);

  const [showAndroidMore, setShowAndroidMore] = useState(false);

  // Sync state refs to prevent race conditions during selection blur
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const showNoteInputRef = useRef(showNoteInput);
  showNoteInputRef.current = showNoteInput;
  const showTranslationRef = useRef(showTranslation);
  showTranslationRef.current = showTranslation;
  const showColorPickerRef = useRef(showColorPicker);
  showColorPickerRef.current = showColorPicker;
  const showAndroidMoreRef = useRef(showAndroidMore);
  showAndroidMoreRef.current = showAndroidMore;

  const hideToolbar = useCallback(() => {
    lookupId.current++;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    selectionAnchorRef.current = undefined;
    selectionContainerRef.current = null;
    setIsVisible(false);
    setShowColorPicker(false);
    setShowNoteInput(false);
    setShowAndroidMore(false);
    setNoteText('');
    setSelectedCategoryId(undefined);
    setShowTranslation(false);
    setShowAICopilot(false);
    setDictionaryResult(null);
    setTranslationResult(null);
    setTranslationError(null);
    setIsExpanded(false);
  }, []);

  // Prevent native context menu from overriding custom toolbar, especially on Android WebViews
  useEffect(() => {
    const preventNativeContextMenu = (e: MouseEvent) => {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) {
        e.preventDefault();
      }
    };
    
    document.addEventListener('contextmenu', preventNativeContextMenu, { capture: true });
    return () => document.removeEventListener('contextmenu', preventNativeContextMenu, { capture: true });
  }, []);

  // Listen for text selection changes
  useEffect(() => {
    const handleSelectionChange = () => {
      const selection = window.getSelection();

      // If selection is happening inside the toolbar itself, don't hide it
      if (selection && selection.anchorNode && toolbarRef.current?.contains(selection.anchorNode)) {
        return;
      }

      if (!selection || selection.isCollapsed || !selection.toString().trim()) {
        // If the user has opened a popup (Note, Translation, Color picker, or Android More),
        // do NOT hide the toolbar just because the native selection collapsed on tap/focus!
        if (
          showNoteInputRef.current ||
          showTranslationRef.current ||
          showColorPickerRef.current ||
          showAndroidMoreRef.current
        ) {
          return;
        }

        // Delay hiding to allow clicking toolbar buttons
        if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = window.setTimeout(() => {
          if (
            showNoteInputRef.current ||
            showTranslationRef.current ||
            showColorPickerRef.current ||
            showAndroidMoreRef.current
          ) {
            return;
          }

          const active = document.activeElement;
          if (toolbarRef.current && toolbarRef.current.contains(active)) return;
          
          // Re-check if we have an active selection inside the toolbar before hiding
          const currentSelection = window.getSelection();
          if (currentSelection && currentSelection.anchorNode && toolbarRef.current?.contains(currentSelection.anchorNode)) {
            return;
          }

          if (!currentSelection?.toString().trim()) {
            hideToolbar();
          }
          hideTimerRef.current = null;
        }, 350);
        return;
      }

      const text = selection.toString().trim();
      if (!text) return;

      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      // Snapshot before Android selection handles disappear when toolbar is tapped.
      selectionAnchorRef.current = buildTextRangeAnchor(selection);
      setSelectedText(text);

      // Snapshot selection rect for intelligent dynamic positioning
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      selectionRectRef.current = rect;
      // Snapshot the element containing the selection for the TTS contentRef, so
      // "Aloud" highlighting/cleanup operate on the real reader content.
      const anchor = range.commonAncestorContainer;
      selectionContainerRef.current = anchor.nodeType === Node.ELEMENT_NODE
        ? (anchor as HTMLElement)
        : (anchor.parentElement as HTMLElement | null);

      // Position toolbar relative to selection with safe bounds
      const isModal = showNoteInput || showTranslation;
      const isCard = isModal || showAICopilot;
      const toolbarWidth = toolbarRef.current?.offsetWidth || (isModal ? 480 : (isCard ? 380 : (showColorPicker ? 500 : 460)));
      const toolbarHeight = toolbarRef.current?.offsetHeight || (isModal ? 360 : (isCard ? 300 : (showColorPicker ? 85 : 45)));

      const vpWidth = window.innerWidth;
      const vpHeight = window.innerHeight;
      const safeMargin = 12;

      let x = 0;
      let y = 0;

      if (isModal) {
        x = (vpWidth - toolbarWidth) / 2;
        y = Math.max(safeMargin, (vpHeight - toolbarHeight) / 2);
      } else if (isCard) {
        x = rect.left + rect.width / 2 - toolbarWidth / 2;
        if (rect.top - toolbarHeight - safeMargin >= safeMargin) {
          y = rect.top - toolbarHeight - 8;
        } else if (rect.bottom + toolbarHeight + safeMargin <= vpHeight - safeMargin) {
          y = rect.bottom + 8;
        } else {
          y = Math.max(safeMargin, vpHeight - toolbarHeight - safeMargin);
        }
      } else {
        x = rect.left + rect.width / 2 - toolbarWidth / 2;
        if (rect.top - toolbarHeight - safeMargin >= safeMargin) {
          y = rect.top - toolbarHeight - 8;
        } else {
          y = rect.bottom + 8;
        }
      }

      x = Math.max(safeMargin, Math.min(x, vpWidth - toolbarWidth - safeMargin));
      y = Math.max(safeMargin, Math.min(y, vpHeight - toolbarHeight - safeMargin));

      setPosition({ x, y });
      setIsVisible(true);
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [hideToolbar, showNoteInput, showTranslation, showColorPicker, showAICopilot]);

  const selectionRectRef = useRef<DOMRect | null>(null);

  // Dynamic repositioning whenever toolbar size or content changes
  const repositionToolbar = useCallback(() => {
    if (!toolbarRef.current) return;
    const isModal = showNoteInput || showTranslation;
    const isCard = isModal || showAICopilot;
    const actualWidth = (isModal ? (toolbarRef.current.offsetWidth >= 440 ? toolbarRef.current.offsetWidth : 480) : toolbarRef.current.offsetWidth) || (isModal ? 480 : (isCard ? 380 : (showColorPicker ? 500 : 460)));
    const actualHeight = (isModal ? (toolbarRef.current.offsetHeight >= 300 ? toolbarRef.current.offsetHeight : 360) : toolbarRef.current.offsetHeight) || (isModal ? 360 : (isCard ? 300 : (showColorPicker ? 85 : 45)));
    const rect = selectionRectRef.current;

    const vpWidth = window.innerWidth;
    const vpHeight = window.innerHeight;
    const safeMargin = 12;

    let x = 0;
    let y = 0;

    if (isModal) {
      // Center the modal directly on screen for optimal user visibility and focus
      x = (vpWidth - actualWidth) / 2;
      y = Math.max(safeMargin, (vpHeight - actualHeight) / 2);
    } else if (rect) {
      x = rect.left + rect.width / 2 - actualWidth / 2;

      if (isCard) {
        const fitsAbove = rect.top - actualHeight - safeMargin >= safeMargin;
        const fitsBelow = rect.bottom + actualHeight + safeMargin <= vpHeight - safeMargin;

        if (fitsAbove) {
          y = rect.top - actualHeight - 8;
        } else if (fitsBelow) {
          y = rect.bottom + 8;
        } else {
          y = Math.max(safeMargin, vpHeight - actualHeight - safeMargin);
        }
      } else {
        if (rect.top - actualHeight - safeMargin >= safeMargin) {
          y = rect.top - actualHeight - 8;
        } else {
          y = rect.bottom + 8;
        }
      }
    } else {
      x = vpWidth / 2 - actualWidth / 2;
      y = vpHeight / 2 - actualHeight / 2;
    }

    const clampedX = Math.max(safeMargin, Math.min(x, vpWidth - actualWidth - safeMargin));
    const clampedY = Math.max(safeMargin, Math.min(y, vpHeight - actualHeight - safeMargin));

    setPosition(prev => {
      if (Math.abs(prev.x - clampedX) < 1 && Math.abs(prev.y - clampedY) < 1) {
        return prev;
      }
      return { x: clampedX, y: clampedY };
    });
  }, [showNoteInput, showTranslation, showColorPicker, showAICopilot]);

  // Click outside to dismiss toolbar
  useEffect(() => {
    if (!isVisible) return;
    const handleOutsidePointer = (e: MouseEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (toolbarRef.current && toolbarRef.current.contains(target)) {
        return;
      }
      if (target.closest('.text-selection-toolbar, [role="dialog"], .text-selection-category-menu')) {
        return;
      }
      hideToolbar();
    };

    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
    };
  }, [isVisible, hideToolbar]);

  // Ensure toolbar stays within bounds on resize, tab switch, or when definition/translation content arrives
  useLayoutEffect(() => {
    if (!isVisible || !toolbarRef.current) return;
    repositionToolbar();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        repositionToolbar();
      });
      ro.observe(toolbarRef.current);
      return () => ro.disconnect();
    }
  }, [
    isVisible,
    showNoteInput,
    showTranslation,
    showColorPicker,
    dictionaryResult,
    translationResult,
    translationLoading,
    translationError,
    repositionToolbar,
  ]);

  useEffect(() => {
    window.addEventListener('resize', repositionToolbar);
    return () => window.removeEventListener('resize', repositionToolbar);
  }, [repositionToolbar]);

  // Focus note input when shown
  useEffect(() => {
    if (showNoteInput && noteInputRef.current) {
      noteInputRef.current.focus();
    }
    if (showNoteInput && categories.length === 0) {
      api.getAnnotationCategories().then(setCategories).catch(logger.error);
    }
  }, [showNoteInput, categories.length]);

  const handleCopy = useCallback(async () => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(selectedText);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = selectedText;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
      }
      useToastStore.getState().addToast({
        title: 'Copied to clipboard',
        variant: 'success',
        duration: 2000,
      });
    } catch {
      try {
        const textArea = document.createElement('textarea');
        textArea.value = selectedText;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
        useToastStore.getState().addToast({
          title: 'Copied to clipboard',
          variant: 'success',
          duration: 2000,
        });
      } catch {
        useToastStore.getState().addToast({
          title: 'Failed to copy',
          variant: 'error',
          duration: 2000,
        });
      }
    }
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [selectedText, hideToolbar]);

  const handleWebSearch = useCallback(() => {
    const query = encodeURIComponent(selectedText.trim());
    window.open(`https://www.google.com/search?q=${query}`, '_blank');
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [selectedText, hideToolbar]);

  const handleShare = useCallback(async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          text: `"${selectedText}"`,
        });
      } catch {
        // User cancelled or share not supported
      }
    } else {
      handleCopy();
    }
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [selectedText, handleCopy, hideToolbar]);

  const getResolvedLocation = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      try {
        const anchor = selectionAnchorRef.current ? JSON.parse(selectionAnchorRef.current) as { chapterIndex?: string } : null;
        if (anchor?.chapterIndex !== undefined && anchor.chapterIndex !== null) {
          return `chapter_${anchor.chapterIndex}`;
        }
      } catch {
        // Fall through to current reader location.
      }
      return currentLocation;
    }
    
    const node = selection.anchorNode;
    if (!node) return currentLocation;
    
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (!element) return currentLocation;
    
    const chapterEl = element.closest('[data-chapter-index]');
    if (chapterEl) {
      const idx = chapterEl.getAttribute('data-chapter-index');
      if (idx !== null) {
        return `chapter_${idx}`;
      }
    }
    return currentLocation;
  }, [currentLocation]);

  const getResolvedRangeAnchor = useCallback((): string | undefined => {
    const selection = window.getSelection();
    if (!selection) return selectionAnchorRef.current;
    return selectionAnchorRef.current ?? buildTextRangeAnchor(selection);
  }, []);

  const handleHighlight = useCallback(async (color: string, label?: string) => {
    try {
      const location = getResolvedLocation();
      const cfiRange = getResolvedRangeAnchor();

      // Look up matching category ID if available
      let catId = selectedCategoryId;
      if (!catId && label) {
        const found = categories.find((c) => c.name.toLowerCase() === label.toLowerCase());
        if (found) {
          catId = found.id;
        }
      }

      await api.createAnnotation(
        bookId,
        'highlight',
        location,
        cfiRange,
        selectedText,
        undefined,
        color,
        catId
      );
      useToastStore.getState().addToast({
        title: label ? `${label} highlight saved` : 'Highlight saved',
        variant: 'success',
        duration: 2000,
      });
      // Notify readers to re-render highlights
      notifyAnnotationsChanged();
    } catch (err) {
      useToastStore.getState().addToast({
        title: 'Failed to save highlight',
        description: getErrorMessage(err),
        variant: 'error',
        duration: 3000,
      });
    }
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [bookId, getResolvedLocation, getResolvedRangeAnchor, selectedText, hideToolbar, selectedCategoryId, categories]);

  // Keyboard shortcuts when selection toolbar is visible (1-4 apply highlight presets, Escape closes)
  useEffect(() => {
    if (!isVisible || showNoteInput) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        window.getSelection()?.removeAllRanges();
        hideToolbar();
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4')) {
        const idx = Number(e.key) - 1;
        const preset = DEFAULT_HIGHLIGHT_PRESETS[idx];
        if (preset) {
          e.preventDefault();
          e.stopPropagation();
          void handleHighlight(preset.value);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [isVisible, showNoteInput, handleHighlight, hideToolbar]);

  const handleAddNote = useCallback(async () => {
    try {
      const location = getResolvedLocation();
      const cfiRange = getResolvedRangeAnchor();
      await api.createAnnotation(
        bookId,
        'note',
        location,
        cfiRange,
        selectedText,
        noteText.trim() || undefined,
        '#fbbf24',
        selectedCategoryId
      );
      useToastStore.getState().addToast({
        title: 'Note saved',
        variant: 'success',
        duration: 2000,
      });
      notifyAnnotationsChanged();
    } catch (err) {
      useToastStore.getState().addToast({
        title: 'Failed to save note',
        description: getErrorMessage(err),
        variant: 'error',
      });
    }
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [bookId, getResolvedLocation, getResolvedRangeAnchor, selectedText, noteText, selectedCategoryId, hideToolbar]);



  const handleSpeak = useCallback(() => {
    if (!TTSEngine.isAvailable()) {
      useToastStore.getState().addToast({
        title: 'Text-to-Speech not available',
        description: 'Your platform does not support speech synthesis',
        variant: 'error',
        duration: 3000,
      });
      return;
    }
    ttsEngine.speak(selectedText, { rate: 1.0 });
    hideToolbar();
    window.getSelection()?.removeAllRanges();
  }, [selectedText, hideToolbar]);

// Client-side in-memory caches for instant 0ms response on repeated lookups

  const handleTranslate = useCallback(async () => {
    const request = ++lookupId.current;
    if (isAndroid) {
      window.getSelection()?.removeAllRanges();
    }
    setShowTranslation(true);
    setTranslationMode('translate');
    setTranslationError(null);
    setDictionaryResult(null);

    const targetLang = usePreferencesStore.getState().preferences?.translationTargetLanguage?.trim() || 'en';
    const cacheKey = `${targetLang}:${selectedText.trim()}`;

    if (translationClientCache.current?.key === cacheKey) {
      setTranslationResult(translationClientCache.current.result);
      setTranslationLoading(false);
      return;
    }

    setTranslationLoading(true);
    setTranslationResult(null);
    try {
      const result = await api.translateText(selectedText, targetLang);
      if (request !== lookupId.current) return;
      if (!result?.translated_text?.trim()) throw new Error('Translation unavailable. Try again later.');
      const upper = (result?.translated_text || '').toUpperCase();
      if (upper.includes('QUERY LENGTH LIMIT EXCEEDED') || upper.includes('MYMEMORY WARNING')) {
        throw new Error('Translation service query limit reached. Please try translating again.');
      }
      translationClientCache.current = { key: cacheKey, result };
      setTranslationResult(result);
    } catch (err: unknown) {
      if (request === lookupId.current) setTranslationError(getErrorMessage(err));
    } finally {
      if (request === lookupId.current) setTranslationLoading(false);
    }
  }, [selectedText]);

  const handleDefine = useCallback(async () => {
    const request = ++lookupId.current;
    if (isAndroid) {
      window.getSelection()?.removeAllRanges();
    }
    setShowTranslation(true);
    setTranslationMode('define');
    setTranslationError(null);
    setDictionaryResult(null);
    setTranslationResult(null);

    try {
      // 1. Strip surrounding boundary quotes, punctuation, brackets from selected text
      const cleanBoundary = selectedText
        .trim()
        .replace(/^[\s"'“”‘’«».,;:!?()[\]{}—–-]+|[\s"'“”‘’«».,;:!?()[\]{}—–-]+$/g, '')
        .trim();

      const isJapanese = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(cleanBoundary);
      const candidate = isJapanese
        ? cleanBoundary.slice(0, 15)
        : (cleanBoundary.split(/\s+/).find((w) => {
            const stripped = w.replace(/^[\s"'“”‘’«».,;:!?()[\]{}—–-]+|[\s"'“”‘’«».,;:!?()[\]{}—–-]+$/g, '');
            return /^[a-zA-Z\u00C0-\u024F]+$/.test(stripped);
          }) || cleanBoundary.split(/\s+/)[0] || '');

      const word = candidate.replace(/^[\s"'“”‘’«».,;:!?()[\]{}—–-]+|[\s"'“”‘’«».,;:!?()[\]{}—–-]+$/g, '').trim();

      if (!word || (!isJapanese && word.length < 2)) {
        setTranslationError('Please select a valid word to define');
        setTranslationLoading(false);
        return;
      }

      const wordKey = `${isJapanese ? 'ja' : 'en'}:${word.toLowerCase()}`;
      if (dictionaryClientCache.current?.key === wordKey) {
        setDictionaryResult(dictionaryClientCache.current.result);
        setTranslationLoading(false);
        return;
      }

      setTranslationLoading(true);
      const result = await api.dictionaryLookup(word, isJapanese ? 'ja' : 'en');
      if (request !== lookupId.current) return;
      if (!result?.meanings?.length) throw new Error('No definition available for this word.');
      dictionaryClientCache.current = { key: wordKey, result };
      setDictionaryResult(result);
    } catch (err: unknown) {
      if (request === lookupId.current) setTranslationError(getErrorMessage(err));
    } finally {
      if (request === lookupId.current) setTranslationLoading(false);
    }
  }, [selectedText]);

  const handleAddVocabulary = useCallback(async () => {
    try {
      let currentCategories = categories;
      
      // If categories haven't been loaded yet, fetch them now
      if (currentCategories.length === 0) {
        currentCategories = await api.getAnnotationCategories();
        setCategories(currentCategories);
      }

      // Find or create Vocabulary category
      let vocabCategory = currentCategories.find(c => c.name.toLowerCase() === 'vocabulary');
      if (!vocabCategory) {
        try {
          vocabCategory = await api.createAnnotationCategory('Vocabulary', '#8b5cf6', 'BookmarkPlus');
          setCategories(prev => [...prev, vocabCategory!]);
        } catch (catErr: unknown) {
          // If creation fails due to unique constraint, try fetching again
          const catMsg = `${getErrorMessage(catErr)} ${String((catErr as { message?: unknown })?.message ?? '')}`;
          if (catMsg.includes('UNIQUE constraint')) {
            currentCategories = await api.getAnnotationCategories();
            setCategories(currentCategories);
            vocabCategory = currentCategories.find(c => c.name.toLowerCase() === 'vocabulary');
          }
          
          if (!vocabCategory) throw catErr;
        }
      }

      const vocabData = translationMode === 'define' && dictionaryResult
        ? JSON.stringify({ type: 'define', data: dictionaryResult })
        : JSON.stringify({ type: 'translate', data: translationResult });

      const currentReaderTheme = useReadingSettings.getState().theme || 'paper';
      const themeColors = READER_THEME_COLORS[currentReaderTheme] || READER_THEME_COLORS.paper;
      const vocabColor = themeColors['--text-link'] || themeColors['--ui-focus'] || '#8B6914';

      await api.createAnnotation(
        bookId,
        'note', // Use note type to comply with DB constraints
        getResolvedLocation(),
        getResolvedRangeAnchor(),
        selectedText,
        vocabData,
        vocabColor,
        vocabCategory.id
      );

      // Save into Spaced Repetition Auto-Deck
      try {
        let sentenceContext = selectedText;
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const container = sel.getRangeAt(0).commonAncestorContainer;
          const fullText = (container.nodeType === Node.TEXT_NODE ? container.parentElement?.textContent : container.textContent) || '';
          const cleanedFull = fullText.replace(/\s+/g, ' ').trim();
          if (cleanedFull.length > 0 && cleanedFull.length < 350) {
            sentenceContext = cleanedFull;
          } else if (cleanedFull.length >= 350) {
            const idx = cleanedFull.indexOf(selectedText);
            if (idx !== -1) {
              const start = Math.max(0, idx - 80);
              const end = Math.min(cleanedFull.length, idx + selectedText.length + 80);
              sentenceContext = (start > 0 ? '...' : '') + cleanedFull.slice(start, end) + (end < cleanedFull.length ? '...' : '');
            }
          }
        }

        const defText = translationMode === 'define' && dictionaryResult
          ? dictionaryResult.meanings.map(m => `[${m.part_of_speech.toUpperCase()}] ` + m.definitions.map((d, i) => `${i + 1}. ${d.definition}`).join('; ')).join('\n')
          : (translationResult?.translated_text || 'Vocabulary item');

        const reading = dictionaryResult?.phonetic || '';
        const wordToSave = dictionaryResult?.word || selectedText.trim();

        await api.addVocabularyWord({
          bookId,
          word: wordToSave,
          cleanWord: wordToSave.toLowerCase(),
          reading: reading || undefined,
          definition: defText,
          sentenceContext,
        });
      } catch (vocabErr) {
        console.warn('[TextSelectionToolbar] Auto-deck recording fallback:', vocabErr);
      }

      useToastStore.getState().addToast({
        title: 'Added to vocabulary & Spaced Repetition Deck',
        variant: 'success',
        duration: 2500,
      });
      notifyAnnotationsChanged();
      setShowTranslation(false);
      hideToolbar();
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      console.error('Failed to add vocabulary annotation:', err);
      useToastStore.getState().addToast({
        title: 'Failed to add vocabulary',
        description: getErrorMessage(err),
        variant: 'error',
      });
    }
  }, [bookId, selectedText, translationMode, dictionaryResult, translationResult, categories, getResolvedLocation, getResolvedRangeAnchor, hideToolbar]);

  return (
    <AnimatePresence>
      {isVisible && isModal && (
        <motion.div
          key="text-selection-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-[9990] bg-black/45 dark:bg-black/65 backdrop-blur-sm pointer-events-auto select-none"
          aria-hidden="true"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (showNoteInput) {
              setShowNoteInput(false);
              setNoteText('');
            }
            if (showTranslation) {
              setShowTranslation(false);
              hideToolbar();
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (showNoteInput) {
              setShowNoteInput(false);
              setNoteText('');
            }
            if (showTranslation) {
              setShowTranslation(false);
              hideToolbar();
            }
          }}
        />
      )}
      {isVisible && (
        <motion.div
          key={isModal ? "text-selection-centered-modal" : "text-selection-floating-toolbar"}
          ref={toolbarRef}
          className={`text-selection-toolbar ${isAndroid ? 'text-selection-toolbar--android' : ''} ${!isModal && showAndroidMore ? 'text-selection-toolbar--more-active' : ''} ${(!showNoteInput && !showTranslation && !showAICopilot) ? 'text-selection-toolbar--pill' : 'text-selection-toolbar--card'} ${showColorPicker ? 'text-selection-toolbar--highlight-active' : ''} ${isModal ? 'text-selection-toolbar--note-active' : ''}`}
          style={isAndroid ? undefined : (isModal ? { left: '50%', top: '50%' } : { left: position.x, top: position.y })}
          initial={
            isAndroid
              ? (isModal ? { opacity: 0, y: 28, scale: 0.98 } : { opacity: 0, y: 20 })
              : isModal
              ? { opacity: 0, scale: 0.96, x: '-50%', y: '-50%' }
              : { opacity: 0, y: 8, scale: 0.96 }
          }
          animate={
            isAndroid
              ? { opacity: 1, y: 0, scale: 1 }
              : isModal
              ? { opacity: 1, scale: 1, x: '-50%', y: '-50%' }
              : { opacity: 1, y: 0, scale: 1 }
          }
          exit={
            isAndroid
              ? (isModal ? { opacity: 0, y: 28, scale: 0.98 } : { opacity: 0, y: 20 })
              : isModal
              ? { opacity: 0, scale: 0.96, x: '-50%', y: '-50%' }
              : { opacity: 0, y: 6, scale: 0.96 }
          }
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (hideTimerRef.current !== null) {
              window.clearTimeout(hideTimerRef.current);
              hideTimerRef.current = null;
            }
          }}
          onMouseDown={(e) => {
            e.stopPropagation();
            if (hideTimerRef.current !== null) {
              window.clearTimeout(hideTimerRef.current);
              hideTimerRef.current = null;
            }
          }}
        >
          {/* Main action buttons: Fig 3 Icon-Top + Fig 2 Sub-view on Android, Single-row on Desktop */}
          {!showNoteInput && !showTranslation && !showAICopilot && (
            isAndroid ? (
              !showAndroidMore ? (
                <div className="grid w-full grid-cols-[1fr_1.2fr_1.25fr_1fr_0.9fr] items-center">
                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex flex-col items-center justify-center min-h-[50px] min-w-0 py-1.5 px-0 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0"
                    onClick={() => {
                      hapticTick();
                      setShowColorPicker(false);
                      window.getSelection()?.removeAllRanges();
                      setShowNoteInput(true);
                    }}
                  >
                    <StickyNote size={20} className="mb-1" style={{ color: 'var(--text-primary)' }} />
                    <span className="text-[clamp(10px,2.9vw,12px)] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>Note</span>
                  </button>

                  <button
                    type="button"
                    className={`text-selection-toolbar-android-btn flex flex-col items-center justify-center min-h-[50px] min-w-0 py-1.5 px-0 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0 ${showColorPicker ? 'text-selection-toolbar-btn--active' : ''}`}
                    onClick={() => {
                      hapticTick();
                      setShowColorPicker(!showColorPicker);
                    }}
                    aria-expanded={showColorPicker}
                    aria-label="Highlight"
                  >
                    <Highlighter size={20} className="mb-1" style={{ color: showColorPicker ? 'var(--ui-focus)' : 'var(--text-primary)' }} />
                    <span className="text-[clamp(10px,2.9vw,12px)] font-medium tracking-tight" style={{ color: showColorPicker ? 'var(--ui-focus)' : 'var(--text-primary)' }}>Highlight</span>
                  </button>

                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex flex-col items-center justify-center min-h-[50px] min-w-0 py-1.5 px-0 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0"
                    onClick={() => {
                      hapticTick();
                      setShowColorPicker(false);
                      handleTranslate();
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mb-1" style={{ color: 'var(--text-primary)' }}>
                      <path d="m5 8 6 6" /><path d="m4 14 6-6 2-3" /><path d="M2 5h12" /><path d="M7 2h1" /><path d="m22 22-5-10-5 10" /><path d="M14 18h6" />
                    </svg>
                    <span className="text-[clamp(10px,2.9vw,12px)] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>Translate</span>
                  </button>

                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex flex-col items-center justify-center min-h-[50px] min-w-0 py-1.5 px-0 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0"
                    onClick={() => {
                      hapticTick();
                      setShowColorPicker(false);
                      handleDefine();
                    }}
                  >
                    <BookOpen size={20} className="mb-1" style={{ color: 'var(--text-primary)' }} />
                    <span className="text-[clamp(10px,2.9vw,12px)] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>Define</span>
                  </button>

                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex flex-col items-center justify-center min-h-[50px] min-w-0 py-1.5 px-0 rounded-xl hover:bg-white/10 active:scale-95 transition-all cursor-pointer shrink-0"
                    onClick={() => {
                      hapticTick();
                      setShowColorPicker(false);
                      setShowAndroidMore(true);
                    }}
                  >
                    <MoreVertical size={20} className="mb-1" style={{ color: 'var(--text-primary)' }} />
                    <span className="text-[clamp(10px,2.9vw,12px)] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>More</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-1 p-1 w-full min-w-[170px]">
                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex items-center gap-3.5 w-full px-3.5 py-2.5 rounded-xl hover:bg-white/10 active:scale-98 transition-all cursor-pointer text-left"
                    onClick={() => {
                      hapticTick();
                      setShowAndroidMore(false);
                    }}
                  >
                    <ArrowLeft size={18} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
                    <span className="text-[13.5px] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>Back</span>
                  </button>

                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex items-center gap-3.5 w-full px-3.5 py-2.5 rounded-xl hover:bg-white/10 active:scale-98 transition-all cursor-pointer text-left"
                    onClick={() => {
                      hapticTick();
                      handleCopy();
                    }}
                  >
                    <Copy size={18} className="shrink-0" />
                    <span className="text-sm font-medium">Copy</span>
                  </button>

                  {aiEnabled && (
                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex items-center gap-3.5 w-full px-3.5 py-2.5 rounded-xl hover:bg-white/10 active:scale-98 transition-all cursor-pointer text-left"
                    onClick={() => {
                      hapticTick();
                      setShowAndroidMore(false);
                      setShowAICopilot(true);
                    }}
                  >
                    <Brain size={18} className="shrink-0" style={{ color: 'var(--text-primary)' }} />
                    <span className="text-[13.5px] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>Ask AI</span>
                  </button>
                  )}

                  <button
                    type="button"
                    className="text-selection-toolbar-android-btn flex items-center gap-3.5 w-full px-3.5 py-2.5 rounded-xl hover:bg-white/10 active:scale-98 transition-all cursor-pointer text-left"
                    onClick={() => {
                      hapticTick();
                      ttsState === 'speaking' ? stopSpeaking() : speakText(selectedText);
                    }}
                  >
                    <Volume2 size={18} className={`shrink-0 ${ttsState === 'speaking' ? "text-primary animate-pulse" : ""}`} style={ttsState !== 'speaking' ? { color: 'var(--text-primary)' } : undefined} />
                    <span className="text-[13.5px] font-medium tracking-tight" style={{ color: 'var(--text-primary)' }}>{ttsState === 'speaking' ? "Stop" : "Aloud"}</span>
                  </button>
                </div>
              )
            ) : (
              /* Single Horizontal Row for Desktop */
              <div className="flex items-center gap-1 p-1">
                <button
                  type="button"
                  className="text-selection-toolbar-btn"
                  onClick={() => {
                    hapticTick();
                    setShowColorPicker(false);
                    handleTranslate();
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m5 8 6 6" /><path d="m4 14 6-6 2-3" /><path d="M2 5h12" /><path d="M7 2h1" /><path d="m22 22-5-10-5 10" /><path d="M14 18h6" />
                  </svg>
                  <span>Translate</span>
                </button>

                <span className="text-selection-toolbar-divider" />

                <button
                  type="button"
                  className="text-selection-toolbar-btn"
                  onClick={() => {
                    hapticTick();
                    setShowColorPicker(false);
                    setShowNoteInput(true);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" />
                    <path d="M14 3v4a2 2 0 0 0 2 2h4" />
                  </svg>
                  <span>Note</span>
                </button>

                <span className="text-selection-toolbar-divider" />

                <button
                  type="button"
                  className={`text-selection-toolbar-btn ${showColorPicker ? 'text-selection-toolbar-btn--active' : ''}`}
                  onClick={() => {
                    hapticTick();
                    setShowColorPicker(!showColorPicker);
                  }}
                  aria-expanded={showColorPicker}
                  aria-label="Highlight"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 11-6 6v3h3l6-6" />
                    <path d="m22 12-4.6 4.6a2.78 2.78 0 0 1-3.9 0l-2.1-2.1a2.78 2.78 0 0 1 0-3.9L16 6" />
                  </svg>
                  <span>Highlight</span>
                </button>

                <span className="text-selection-toolbar-divider" />

                <button
                  type="button"
                  className="text-selection-toolbar-btn"
                  onClick={() => {
                    hapticTick();
                    ttsState === 'speaking' ? stopSpeaking() : speakText(selectedText);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={ttsState === 'speaking' ? "text-primary animate-pulse" : ""}>
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  </svg>
                  <span>{ttsState === 'speaking' ? "Stop" : "Aloud"}</span>
                </button>

                <span className="text-selection-toolbar-divider" />

                <button
                  type="button"
                  className="text-selection-toolbar-btn"
                  onClick={() => {
                    hapticTick();
                    setShowColorPicker(false);
                    handleDefine();
                  }}
                  title="Lookup in Offline & Online Dictionaries"
                >
                  <BookOpen size={14} style={{ color: 'var(--text-primary)' }} />
                  <span>Dictionary</span>
                </button>

                <span className="text-selection-toolbar-divider" />

                {!isAndroid && aiEnabled && (
                  <>
                    <button
                      type="button"
                      className="text-selection-toolbar-btn"
                      onClick={() => {
                        hapticTick();
                        setShowAICopilot(!showAICopilot);
                        setShowTranslation(false);
                        setShowNoteInput(false);
                        setShowColorPicker(false);
                      }}
                    >
                      <Brain size={14} style={{ color: 'var(--text-primary)' }} />
                      <span>Ask AI</span>
                    </button>

                    <span className="text-selection-toolbar-divider" />
                  </>
                )}

                <button
                  type="button"
                  className="text-selection-toolbar-btn"
                  onClick={() => {
                    hapticTick();
                    setShowColorPicker(false);
                    handleCopy();
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                  <span>Copy</span>
                </button>
              </div>
            )
          )}

          {/* Minimal sleek color picker for highlight */}
          {showColorPicker && !showNoteInput && !showTranslation && !showAICopilot && (
            <motion.div
              className="text-selection-highlight-panel w-full"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
            >
              <div
                className="w-full h-px my-1.5"
                style={{ background: 'var(--ui-divider, var(--ui-border))', opacity: 0.35 }}
              />

              {/* Minimal 1-tap color swatches — evenly spaced with theme-styled tooltips */}
              <div className="flex items-center justify-evenly gap-1.5 px-1 py-1">
                {DEFAULT_HIGHLIGHT_PRESETS.map((c) => {
                  const currentLabel = highlightLabels[c.value] || c.defaultLabel;
                  return (
                    <ReaderTooltip
                      key={c.value}
                      content={`${c.name} • ${currentLabel}`}
                      side="bottom"
                      sideOffset={6}
                    >
                      <button
                        type="button"
                        className="text-selection-quick-swatch group relative w-7 h-7 rounded-full cursor-pointer flex items-center justify-center shrink-0 active:scale-90 transition-transform"
                        style={{ backgroundColor: c.value }}
                        onClick={() => {
                          hapticTick();
                          handleHighlight(c.value, currentLabel);
                        }}
                        aria-label={`Highlight: ${currentLabel}`}
                      >
                        <span className="absolute inset-0 rounded-full ring-[1.5px] ring-inset ring-black/15 dark:ring-white/20 pointer-events-none group-hover:ring-black/35 transition-all" />
                      </button>
                    </ReaderTooltip>
                  );
                })}
              </div>
            </motion.div>
          )}

          {/* Note input */}
          {showNoteInput && (
            <motion.div
              className="text-selection-toolbar-note"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              {/* Card Header */}
              <div className="flex items-center justify-between pb-2.5 border-b border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-[color-mix(in_srgb,var(--ui-focus)_12%,var(--bg-secondary))] text-[var(--ui-focus)] border border-[color-mix(in_srgb,var(--ui-focus)_25%,transparent)] flex items-center justify-center shrink-0 shadow-2xs">
                    <StickyNote size={15} strokeWidth={2.4} />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm tracking-tight text-[var(--text-primary)] leading-tight">
                      Add Note
                    </h3>
                    {isAndroid && (
                      <span className="text-[10px] font-medium text-[var(--text-tertiary)] block leading-none mt-0.5">
                        Personal note or reflection
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { setShowNoteInput(false); setNoteText(''); }}
                  className={cn(
                    "flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] active:scale-90 transition-all cursor-pointer",
                    isAndroid ? "size-11 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)]" : "w-7 h-7 rounded-xl hover:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)]"
                  )}
                  aria-label="Close note"
                >
                  <X size={14} />
                </button>
              </div>

              {/* Selected Text Quote Preview */}
              {selectedText && (
                <div className={cn(
                  "relative rounded-2xl border border-[color-mix(in_srgb,var(--ui-border)_65%,transparent)] bg-[color-mix(in_srgb,var(--text-primary)_3%,var(--bg-secondary))] px-3.5 py-2.5 transition-all select-none",
                  isAndroid ? "border-l-3 border-l-[var(--ui-focus)]" : ""
                )}>
                  <div className="flex items-center gap-1.5 mb-1 text-[var(--ui-focus)]">
                    <Quote size={11} className="rotate-180 shrink-0 opacity-80" />
                    <span className="text-[9.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
                      Selected Passage
                    </span>
                  </div>
                  <p className="font-serif italic text-xs leading-relaxed text-[var(--text-primary)] opacity-90 line-clamp-3 select-none">
                    “{selectedText.trim()}”
                  </p>
                </div>
              )}

              {/* Textarea */}
              <textarea
                ref={noteInputRef}
                className="text-selection-note-input"
                aria-label="Note"
                placeholder="Write a note…"
                value={noteText}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onTouchEnd={(e) => e.stopPropagation()}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    handleAddNote();
                  }
                  if (e.key === 'Escape') {
                    setShowNoteInput(false);
                    setNoteText('');
                  }
                }}
                rows={3}
                autoFocus
              />

              {/* Category Cards (Zero truncation on Android via responsive 2-col grid) */}
              {categories.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[10.5px] font-bold text-[var(--text-tertiary)] uppercase tracking-wider block">
                      Category
                    </span>
                    {selectedCategoryId !== undefined && (
                      <button
                        type="button"
                        onClick={() => setSelectedCategoryId(undefined)}
                        className="text-[10.5px] font-semibold text-[var(--ui-focus)] hover:underline transition-colors cursor-pointer"
                      >
                        Reset to General
                      </button>
                    )}
                  </div>

                  <div className={isAndroid ? "grid grid-cols-2 gap-2" : "grid grid-cols-3 gap-2"}>
                    {[
                      {
                        id: undefined as number | undefined,
                        name: 'General',
                        Icon: StickyNote,
                      },
                      ...categories.map((c) => ({
                        id: c.id,
                        name: c.name,
                        Icon: getCategoryIconComponent(c.name, c.icon),
                      })),
                    ].map((cat) => {
                      const isSelected = selectedCategoryId === cat.id;
                      const Icon = cat.Icon;

                      return (
                        <button
                          key={cat.name}
                          type="button"
                          onClick={() => setSelectedCategoryId(isSelected && cat.id !== undefined ? undefined : cat.id)}
                          className={cn(
                            "flex items-center gap-2 rounded-xl border text-left transition-all cursor-pointer select-none outline-none focus:outline-none",
                            isAndroid ? "min-h-11 py-2 px-2" : "py-1.5 px-2.5",
                            isSelected
                              ? "bg-[var(--ui-focus)] !text-white border-transparent shadow-[0_3px_8px_-1px_rgba(0,0,0,0.2)] font-bold active:scale-98"
                              : isAndroid
                                ? "border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)] bg-[color-mix(in_srgb,var(--text-primary)_4%,var(--bg-secondary))] text-[var(--text-primary)] shadow-[0_1px_3px_rgba(0,0,0,0.06)] font-medium active:scale-98"
                                : "border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)] bg-[color-mix(in_srgb,var(--text-primary)_4%,var(--bg-secondary))] text-[var(--text-primary)] hover:border-[var(--ui-focus)] hover:bg-[color-mix(in_srgb,var(--ui-focus)_8%,var(--bg-secondary))] shadow-[0_2px_5px_-1px_rgba(0,0,0,0.12),0_1px_3px_-1px_rgba(0,0,0,0.06)] font-medium active:scale-98"
                          )}
                        >
                          <div
                            className={cn(
                              "w-5 h-5 rounded-lg flex items-center justify-center shrink-0 transition-all",
                              isSelected
                                ? "bg-white/20 !text-white"
                                : "bg-[color-mix(in_srgb,var(--text-primary)_7%,transparent)] text-[var(--text-secondary)] shadow-inner"
                            )}
                          >
                            <Icon size={12} strokeWidth={2.4} />
                          </div>

                          <span
                            className={cn(
                              "text-xs truncate leading-tight flex-1 transition-colors",
                              isSelected
                                ? "!text-white font-bold"
                                : "text-[var(--text-primary)]"
                            )}
                          >
                            {cat.name}
                          </span>

                          {isSelected && (
                            <Check size={12} strokeWidth={3} className="!text-white shrink-0 ml-auto" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Footer Actions */}
              <div className={cn(
                "flex items-center border-t border-[color-mix(in_srgb,var(--ui-border)_40%,transparent)]",
                isAndroid ? "sticky bottom-0 z-10 bg-[var(--bg-elevated)] pt-2 gap-2.5 w-full justify-between" : "pt-1 justify-between"
              )}>
                {!isAndroid && (
                  <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--text-tertiary)] hidden sm:flex select-none">
                    <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)] border border-[color-mix(in_srgb,var(--ui-border)_60%,transparent)] shadow-2xs">
                      ⌘ ↵
                    </kbd>
                    <span>to save</span>
                  </div>
                )}
                <div className={cn("flex items-center gap-2", isAndroid ? "w-full justify-between" : "ml-auto")}>
                  <button
                    type="button"
                    className={cn(
                      "rounded-xl text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] active:scale-95 transition-all cursor-pointer",
                      isAndroid ? "flex-1 min-h-11 border border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)] bg-[color-mix(in_srgb,var(--text-primary)_4%,var(--bg-secondary))] flex items-center justify-center" : "px-3.5 py-1.5"
                    )}
                    onClick={() => { setShowNoteInput(false); setNoteText(''); }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className={cn(
                      "text-selection-toolbar-btn--save-note rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:brightness-100 disabled:shadow-none shadow-xs active:scale-95",
                      isAndroid ? "flex-1 min-h-11" : "px-4 py-1.5"
                    )}
                    onClick={handleAddNote}
                    disabled={!noteText.trim()}
                  >
                    <Check size={14} strokeWidth={2.5} className="text-white" />
                    <span>Save Note</span>
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {showTranslation && (
            <TranslationPopup
              selectedText={selectedText}
              mode={translationMode}
              loading={translationLoading}
              dictionaryResult={dictionaryResult}
              translationResult={translationResult}
              error={translationError}
              onClose={() => {
                hideToolbar();
                window.getSelection()?.removeAllRanges();
              }}
              onAddVocabulary={handleAddVocabulary}
              onSwitchMode={(mode) => {
                if (mode === 'define') handleDefine();
                else handleTranslate();
              }}
              onRetry={() => {
                if (translationMode === 'define') handleDefine();
                else handleTranslate();
              }}
            />
          )}

          {showAICopilot && (
            <AICopilotPopup
              selectedText={selectedText}
              context={{
                bookId,
                selectedText,
              }}
              onClose={() => {
                setShowAICopilot(false);
              }}
              onSaveAsNote={(aiNote) => {
                setNoteText(aiNote);
                setShowAICopilot(false);
                setShowNoteInput(true);
              }}
            />
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
