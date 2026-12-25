import { capturePlace, restorePlace, encodePlace, decodeOffset, type ReadingPlace } from '@/lib/readingPlace';
import { logger } from '@/lib/logger';
import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { convertFileSrc } from '@tauri-apps/api/core';
import { api, isAndroid, getEpubResourceUrl } from '@/lib/tauri';
import type { Annotation, BookMetadata, Chapter, TocEntry } from '@/lib/tauri';
import { findCurrentTocEntry } from '@/lib/toc';
import { useReaderUIStore, useReadingSettings, applyReaderThemeToElement, removeReaderThemeFromElement, applyAllSettingsToDOM } from '@/store/premiumReaderStore';
import { syncReaderStatusBar, restoreAppStatusBar } from '@/lib/statusBarTheme';
import { useReaderStore } from '@/store/readerStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useDoodleStore } from '@/store/doodleStore';
import { usePremiumReaderKeyboard } from '@/hooks/usePremiumReaderKeyboard';
import { useFullscreen } from '@/hooks/useFullscreen';
import { FootnotePopover } from './FootnotePopover';
import { useReadingSession } from '@/hooks/useReadingSession';
import { PremiumSidebar } from './PremiumSidebar';
import { DoodleCanvas } from './DoodleCanvas';
import { DoodleToolbar } from './DoodleToolbar';
import { turnPaper, usesPaper } from './paperTurn';
import { PageFlipEngine, type PageFlipHandle } from './PageFlipEngine';
import { TextSelectionToolbar } from './TextSelectionToolbar';
import { ReaderAnnotationTooltip } from './ReaderAnnotationTooltip';
import { ReaderContextMenu } from './ReaderContextMenu';
import { ChevronLeft, ChevronRight, Loader2, AlertCircle, Search, BookOpen, Highlighter, Bookmark, List } from '@/components/icons';
import { ReaderTooltip } from './ReaderTooltip';
import { escapeHtml } from '@/lib/sanitize';
import DOMPurify from 'dompurify';
import { applyHighlightsToDOM, scrollToAnnotationMark } from '@/lib/highlightAnnotations';
import { scrollElementToCenter, scrollCanvasToSearchTerm, findBestMatchingBlock } from '@/lib/sceneHighlight';
import { notifyAnnotationsChanged, onAnnotationsChanged } from '@/lib/annotationEvents';
import { handleExternalLinkClick } from '@/lib/externalLinks';
import { useToastStore } from '@/store/toastStore';
import { ReaderTopBar } from './ReaderTopBar';
import { ReadingProgressIndicator } from './ReadingProgressIndicator';
import { BedtimeNightVeil } from './BedtimeNightVeil';
import { useSleepTimerStore } from '@/store/sleepTimerStore';
import { countWordsFromHtml } from '@/lib/readingPacing';
import { isSelectionOrNoteActive, isTouchOnSelectionOrModal } from '@/lib/selectionLock';
import { ContinuousEpubView } from './ContinuousEpubView';
import { triggerHaptic } from '@/lib/haptics';
import { BookSkeletonLoading } from './BookSkeletonLoading';
import type { ReaderContent } from './readerContent';
import '@/styles/premium-reader.css';
import '@/styles/themes/paper-theme.css';
import '@/styles/page-flip.css';
import '@/styles/marginalia.css';
import { TTSControlBar } from './TTSControlBar';
import { Compass, Brain, Calendar, Sun, Moon, ChevronUp, ChevronDown, X } from 'lucide-react';
import { CartographyHUD } from './CartographyHUD';
import { VocabularyReviewModal } from './VocabularyReviewModal';
import { ReaderBorderDeckle } from './ReaderBorderDeckle';
import { ReaderFolioFrame } from './ReaderFolioFrame';
import { ReaderFocusVignette } from './ReaderFocusVignette';
import { ReaderMarginRhythmBeads } from './ReaderMarginRhythmBeads';
import {
  detectEraFromTitle,
  getNextPovChapter,
  getPrevPovChapter,
  getPovArcProgress,
} from '@/lib/povChronology';

interface PremiumEpubReaderProps {
  bookPath: string;
  bookId: number;
  readerContent?: ReaderContent | null;
  onClose: () => void;
}

// Sanitizer config mirrors sanitizeBookContent (rich book-content subset; script
// and event-handler XSS stripped) but additionally permits the shiori-epub custom
// protocol URIs that processEpubHtml emits (desktop: shiori-epub://, Windows:
// tauri://; Android's http://shiori-epub.localhost is already http:). Kept local
// because the default DOMPurify URI regexp drops any unknown scheme — which would
// silently strip every resourced <img> src at injection time.
const EPUB_SAFE_URI_REGEXP =
  /^(?:(?:https?|mailto|tel|callto|sms|cid|xmpp):|(?:shiori-epub|tauri):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

function sanitizeChapterHtml(content: string): string {
  return DOMPurify.sanitize(content, {
    // Keep style attributes — books rely on inline styles for formatting
    ADD_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'select', 'button'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur'],
    ALLOWED_URI_REGEXP: EPUB_SAFE_URI_REGEXP,
  });
}

function parseNotePreview(noteContent?: string): string {
  if (!noteContent) return '';
  try {
    const parsed = JSON.parse(noteContent);
    if (parsed.type === 'define' && parsed.data?.meanings) {
      return parsed.data.meanings.map((m: any) => m.definitions?.[0]?.definition).filter(Boolean).join('; ');
    }
    if (parsed.type === 'translate' && parsed.data?.translated_text) {
      return parsed.data.translated_text;
    }
  } catch {
    // Plain text note
  }
  return noteContent;
}

/**
 * Detect if a chapter contains zero readable or visual content
 * (e.g. empty splash/root stubs, whitespace/&nbsp;-only wrappers).
 */
export function isChapterHtmlBlank(html: string): boolean {
  if (!html || !html.trim()) return true;
  // If it has any image or svg image, it is NOT blank
  if (/<(?:\w+:)?(?:img|image)\b/i.test(html)) return false;
  // If it has visible SVG graphics or text, it is NOT blank
  if (/<(?:path|rect|circle|polygon|polyline|text)\b/i.test(html)) return false;
  // Strip head, script, style
  const withoutHead = html.replace(/<(?:head|script|style)\b[^>]*>[\s\S]*?<\/(?:head|script|style)>/gi, '');
  // Strip tags and whitespace entities
  const text = withoutHead
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|#160|ensp|emsp);/gi, ' ')
    .trim();
  return text.length === 0;
}

export function ChapterHtml({ content, isFirstPage }: { content: string; isFirstPage?: boolean }) {
  const html = useMemo(() => sanitizeChapterHtml(content), [content]);
  return (
    <div
      className={`premium-chapter-content ${isFirstPage ? 'premium-chapter-content--first-page' : ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

// Strip leading ../ and ./ (plus any fragment) from an EPUB-relative resource
// path — same sanitization the old base64 inliner applied before fetching.
function cleanEpubPath(path: string): string {
  let clean = path.split('#')[0];
  while (clean.startsWith('../') || clean.startsWith('./')) {
    clean = clean.replace(/^\.\.\//, '').replace(/^\.\//, '');
  }
  return clean;
}

// Rewrite url() references inside inlined CSS to absolute shiori-epub:// URLs.
// Relative refs inside CSS resolve against the CSS file's location (baseUrl),
// NOT the app document — so fonts/images load lazily through the protocol.
function rewriteCssUrls(css: string, baseUrl: string, bookId: number): string {
  const urlRe = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  return css.replace(urlRe, (whole, quote: string, ref: string) => {
    const trimmed = ref.trim();
    if (trimmed.startsWith('data:') || trimmed.startsWith('http') || trimmed.startsWith('#')) {
      return whole;
    }
    try {
      const abs = new URL(trimmed, baseUrl);
      // Only rewrite refs that resolve back into the EPUB protocol.
      if (!/^(shiori-epub:|tauri:|https?:)/i.test(abs.protocol)) return whole;
      // abs.pathname is percent-encoded and still carries the /<bookId>/ prefix.
      const rel = decodeURIComponent(abs.pathname.replace(/^\/(\d+)\//, ''));
      const cleaned = cleanEpubPath(rel);
      if (cleaned) {
        return `url(${quote || "'"}${getEpubResourceUrl(bookId, cleaned)}${quote || "'"})`;
      }
    } catch {
      // malformed url() — leave untouched
    }
    return whole;
  });
}

// Rewrite one src/srcset/href attribute value (no fetch, no base64).
function rewriteResourceValue(attr: string, value: string, bookId: number): string {
  if (attr === 'srcset') {
    return value
      .split(',')
      .map((candidate) => {
        const parts = candidate.trim().split(/\s+/);
        const url = parts[0];
        if (url.startsWith('http') || url.startsWith('data:')) return candidate;
        const clean = cleanEpubPath(url);
        if (!clean) return candidate;
        const suffix = parts.length > 1 ? ` ${parts.slice(1).join(' ')}` : '';
        return `${getEpubResourceUrl(bookId, clean)}${suffix}`;
      })
      .join(', ');
  }
  const clean = cleanEpubPath(value);
  return clean ? getEpubResourceUrl(bookId, clean) : value;
}

export async function processEpubHtml(bookId: number, html: string): Promise<string> {
  // Step 1: Process CSS stylesheets. <link rel=stylesheet> tags can't be kept
  // as-is: DOMPurify strips <link> tags entirely at injection time (and the
  // reader injects into the app document, not an iframe). So the CSS is still
  // inlined as <style> — but url() references inside it (fonts/images) are
  // rewritten to absolute shiori-epub:// URLs instead of base64 data URIs, and
  // the WebView fetches those lazily through the custom protocol.
  //
  // K3-006: collect all CSS link tags first, then fetch them with bounded
  // concurrency (≤4 at a time) instead of sequential await-per-tag.
  const cssLinkRegex = /<link[^>]+rel=["']stylesheet["'][^>]*>/gi;
  const cssMatches = Array.from(html.matchAll(cssLinkRegex));

  // Build a map: linkTag → replacement (<style>…</style> or '')
  const cssReplacements = new Map<string, string>();

  if (cssMatches.length > 0) {
    // Bounded concurrency: process up to 4 CSS files in parallel.
    const BATCH = 4;
    for (let i = 0; i < cssMatches.length; i += BATCH) {
      const batch = cssMatches.slice(i, i + BATCH);
      await Promise.all(batch.map(async (match) => {
        const linkTag = match[0];
        if (cssReplacements.has(linkTag)) return; // deduplicate
        const hrefMatch = linkTag.match(/href=["']([^"']+)["']/i);
        if (!hrefMatch) { cssReplacements.set(linkTag, ''); return; }
        const cssPath = hrefMatch[1];
        if (cssPath.startsWith('http') || cssPath.startsWith('data:')) return;
        try {
          const cleanPath = cleanEpubPath(cssPath);
          const cssData = await api.getEpubResource(bookId, cleanPath);
          const cssText = new TextDecoder().decode(new Uint8Array(cssData));
          const cssWithProtoUrls = rewriteCssUrls(cssText, getEpubResourceUrl(bookId, cleanPath), bookId);
          cssReplacements.set(linkTag, `<style type="text/css">\n${cssWithProtoUrls}\n</style>`);
        } catch {
          cssReplacements.set(linkTag, '');
        }
      }));
    }
  }

  // Apply CSS replacements in a single pass over the HTML string.
  let processedHtml = html;
  for (const [linkTag, replacement] of cssReplacements) {
    // Use a literal string replace (no regex) — linkTag is an exact match.
    processedHtml = processedHtml.split(linkTag).join(replacement);
  }

  try {
    const imgPaths = new Set<string>();
    for (const m of processedHtml.matchAll(/<img\b[^>]*?\bsrc="([^"']+)"/gi)) {
      const src = m[1];
      if (src.startsWith('http') || src.startsWith('data:') || src.startsWith('#')) continue;
      imgPaths.add(cleanEpubPath(src));
    }
    if (imgPaths.size > 0) {
      const sizes = await api.getEpubImageSizes(bookId, Array.from(imgPaths));
      if (sizes.length > 0) {
        const sizeMap = new Map<string, [number, number]>();
        for (const [p, w, h] of sizes) sizeMap.set(p, [w, h]);
        processedHtml = processedHtml.replace(/<img\b[^>]*>/gi, (tag) => {
          if (/\b(width|height)\s*=/i.test(tag)) return tag; // already sized by the EPUB
          const sm = tag.match(/\bsrc="([^"']+)"/i);
          if (!sm) return tag;
          const size = sizeMap.get(cleanEpubPath(sm[1]));
          if (!size) return tag;
          return tag.replace(/<img\b/i, `<img width="${size[0]}" height="${size[1]}"`);
        });
      }
    }
  } catch {
    // Best-effort: if sizing fails, the reactive post-decode stamp still applies.
  }

  // Step 2: Rewrite images/media/resources — no fetch + base64, just point
  // src/srcset/href at the custom protocol and let the WebView fetch and
  // decode lazily (custom protocols are async, so early injection is fine).
  //
  // K3-006: single-pass replace with a replacer function instead of a
  // per-resource loop that allocated the whole string on every iteration.
  // The replacer is called for each match without rebuilding processedHtml.
  const srcRegex = /\b(src|srcset|href|xlink:href)=(["'])([^"']+)\2/gi;
  processedHtml = processedHtml.replace(srcRegex, (whole, attr: string, quote: string, originalPath: string, offset: number, fullStr: string) => {
    // Skip absolute URLs, data URIs, anchors, and CSS files (already processed)
    if (
      originalPath.startsWith('http') ||
      originalPath.startsWith('data:') ||
      originalPath.startsWith('#') ||
      originalPath.endsWith('.css')
    ) {
      return whole;
    }

    // Skip HTML files (internal anchor links, not embedded resources)
    const originalPathLower = originalPath.toLowerCase();
    if (
      originalPathLower.includes('.xhtml') ||
      originalPathLower.includes('.html') ||
      originalPathLower.includes('.htm') ||
      originalPathLower.includes('.xml')
    ) {
      return whole;
    }

    const rewritten = rewriteResourceValue(attr, originalPath, bookId);
    // For SVG <image> elements, supply both href and xlink:href for maximum browser/WebView compatibility
    const surrounding = fullStr.slice(Math.max(0, offset - 24), offset).toLowerCase();
    if (surrounding.includes('<image') && (attr === 'href' || attr.toLowerCase() === 'xlink:href')) {
      return `href="${rewritten}" xlink:href="${rewritten}"`;
    }

    return `${attr}="${rewritten}"`;
  });

  // Step 3: Normalize SVG covers & illustrations
  // Calibre and EPUB generators often add preserveAspectRatio="none" which distorts covers,
  // or width="100%" / height="100%" with no constraints.
  // Normalize <svg:svg> to <svg> WITHOUT corrupting <svg:image>!
  processedHtml = processedHtml.replace(/<(?:\w+:)?svg(?=[\s>])([^>]*)>/gi, (_whole, attrs) => {
    let cleanAttrs = attrs;
    if (/preserveAspectRatio=["']none["']/i.test(cleanAttrs)) {
      cleanAttrs = cleanAttrs.replace(/preserveAspectRatio=["']none["']/i, 'preserveAspectRatio="xMidYMid meet"');
    } else if (!/preserveAspectRatio=/i.test(cleanAttrs)) {
      cleanAttrs += ' preserveAspectRatio="xMidYMid meet"';
    }
    if (/class=["']/i.test(cleanAttrs)) {
      cleanAttrs = cleanAttrs.replace(/class=["']([^"']*)["']/i, 'class="$1 epub-svg-illustration"');
    } else {
      cleanAttrs += ' class="epub-svg-illustration"';
    }
    return `<svg ${cleanAttrs}>`;
  });
  processedHtml = processedHtml.replace(/<\/(?:\w+:)?svg>/gi, '</svg>');
  processedHtml = processedHtml.replace(/<(?:\w+:)?image(?=[\s>])/gi, '<image');
  processedHtml = processedHtml.replace(/<\/(?:\w+:)?image>/gi, '</image>');

  // Step 4: Tag cover pages with epub-cover-wrapper
  const withoutHead = html.replace(/<(?:head|script|style)\b[^>]*>[\s\S]*?<\/(?:head|script|style)>/gi, '');
  const bodyText = withoutHead
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:nbsp|#160|ensp|emsp);/gi, ' ')
    .trim();
  const hasVisual = /<(?:\w+:)?(?:img|image|svg)\b/i.test(withoutHead);

  const isCoverPage =
    /<meta\s+[^>]*name=["'](?:calibre:cover|cover)["']/i.test(html) ||
    /<title>[^<]*\b(?:cover|title\s*page)\b[^<]*<\/title>/i.test(html) ||
    /\b(?:class|id)=["'][^"']*\b(?:cover|titlepage|ebookmaker-coverpage|cover-nav-unit)\b[^"']*["']/i.test(html) ||
    /\bepub:type=["'][^"']*\bcover\b[^"']*["']/i.test(html) ||
    (hasVisual && bodyText.length < 150); // Standalone illustration or cover page with minimal/no text

  if (isCoverPage && !processedHtml.includes('epub-cover-wrapper')) {
    processedHtml = `<div class="epub-cover-wrapper">${processedHtml}</div>`;
  }

  return processedHtml;
}

/**
 * Apply search-term highlighting to already-processed chapter HTML.
 * Cheaper than re-inlining every resource per new search term: the two-layer
 * cache (base chapter, then highlighted variant) keeps resource work done
 * exactly once per chapter.
 */
export function applySearchHighlight(html: string, searchTerm?: string | null): string {
  if (!searchTerm?.trim()) return html;
  return highlightSearchTerm(html, searchTerm);
}

// Helper function to highlight search terms in HTML (case-insensitive, preserves HTML tags, punctuation-tolerant)
function highlightSearchTerm(html: string, searchTerm: string): string {
  if (!searchTerm || !searchTerm.trim()) return html;

  // Create a temporary DOM element to parse HTML safely
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // Extract clean alphanumeric tokens for flexible punctuation-agnostic matching
  const words = searchTerm
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  // 1. Build flexible regex matching words across punctuation, smart quotes, dashes, entities
  let regex: RegExp;
  if (words.length >= 2) {
    const sliceWords = words.length > 7 ? words.slice(0, 6) : words;
    const flexPattern = sliceWords
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s,.:;!?"\'“”‘’—–\\-]+');
    regex = new RegExp(`(${flexPattern})`, 'gi');
  } else {
    const escapedTerm = searchTerm.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    regex = new RegExp(`(${escapedTerm})`, 'gi');
  }

  let matchFound = false;

  // Recursive function to highlight text nodes only
  const highlightTextNodes = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || '';
      if (regex.test(text)) {
        matchFound = true;
        const highlightedHTML = text.replace(regex, (match) => `<mark class="search-highlight">${escapeHtml(match)}</mark>`);
        const span = document.createElement('span');
        span.innerHTML = highlightedHTML;
        node.parentNode?.replaceChild(span, node);
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      // Don't highlight inside <script>, <style>, or <mark> tags
      const tagName = (node as Element).tagName?.toLowerCase();
      if (tagName !== 'script' && tagName !== 'style' && tagName !== 'mark') {
        Array.from(node.childNodes).forEach(highlightTextNodes);
      }
    }
  };

  highlightTextNodes(doc.body);

  // If exact phrase wasn't found in a single text node (e.g. broken across inline formatting),
  // locate the best-matching paragraph block and spotlight it specifically (never across global body).
  if (!matchFound) {
    const bestBlock = findBestMatchingBlock(doc.body, searchTerm);
    if (bestBlock) {
      bestBlock.setAttribute('data-target-scene', 'true');
      bestBlock.classList.add('scene-dialogue-highlight');
      matchFound = true;

      const significantWords = words.filter((w) => w.length >= 4 || /^[A-Z]/.test(w));
      if (significantWords.length > 0) {
        const altPattern = significantWords
          .slice(0, 6)
          .map((w) => `\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
          .join('|');
        const altRegex = new RegExp(`(${altPattern})`, 'gi');

        const highlightBlockNodes = (node: Node) => {
          if (node.nodeType === Node.TEXT_NODE) {
            const text = node.textContent || '';
            if (altRegex.test(text)) {
              const highlightedHTML = text.replace(altRegex, (match) => `<mark class="search-highlight">${escapeHtml(match)}</mark>`);
              const span = document.createElement('span');
              span.innerHTML = highlightedHTML;
              node.parentNode?.replaceChild(span, node);
            }
          } else if (node.nodeType === Node.ELEMENT_NODE) {
            const tagName = (node as Element).tagName?.toLowerCase();
            if (tagName !== 'script' && tagName !== 'style' && tagName !== 'mark') {
              Array.from(node.childNodes).forEach(highlightBlockNodes);
            }
          }
        };
        highlightBlockNodes(bestBlock);
      }
    }
  }

  // Add styles for highlighted text and scene pulse glow
  const style = doc.createElement('style');
  style.textContent = `
    .search-highlight {
      background-color: color-mix(in srgb, #fbbf24 38%, transparent) !important;
      color: inherit !important;
      border-radius: 6px !important;
      padding: 1px 4px !important;
      box-shadow: inset 0 0 0 1px color-mix(in srgb, #fbbf24 60%, transparent), 0 1px 4px color-mix(in srgb, #fbbf24 20%, transparent) !important;
      font-weight: 500;
      display: inline;
      transition: all 0.3s ease;
    }
    .search-highlight--active {
      background-color: color-mix(in srgb, #f59e0b 60%, transparent) !important;
      box-shadow: 0 0 0 3px color-mix(in srgb, #f59e0b 50%, transparent), 0 0 16px color-mix(in srgb, #f59e0b 40%, transparent) !important;
    }
    @keyframes scenePulseGlow {
      0% {
        background-color: color-mix(in srgb, var(--ui-focus) 28%, transparent) !important;
        box-shadow: 0 0 0 4px color-mix(in srgb, var(--ui-focus) 35%, transparent) !important;
      }
      60% {
        background-color: color-mix(in srgb, var(--ui-focus) 14%, transparent) !important;
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--ui-focus) 20%, transparent) !important;
      }
      100% {
        background-color: transparent !important;
        box-shadow: none !important;
      }
    }
    .scene-dialogue-highlight {
      animation: scenePulseGlow 3.5s ease-out forwards !important;
      border-radius: 8px !important;
      transition: background-color 0.5s ease, box-shadow 0.5s ease !important;
    }
    [data-reader-theme="dark"] .search-highlight,
    [data-reader-theme="black"] .search-highlight,
    [data-reader-theme="paper-dark"] .search-highlight {
      background-color: color-mix(in srgb, #f59e0b 35%, transparent) !important;
      color: inherit !important;
      box-shadow: inset 0 0 0 1px color-mix(in srgb, #f59e0b 60%, transparent), 0 0 10px color-mix(in srgb, #f59e0b 30%, transparent) !important;
    }
  `;
  doc.head.appendChild(style);

  return doc.documentElement.outerHTML;
}

// ─── Processed-chapter LRU cache ─────────────────────────────────────────────
// Cache the fully processed Chapter (HTML with shiori-epub protocol URIs and inlined
// CSS styles) keyed by book+index+highlight-term so revisiting a chapter in simple or
// continuous mode is a Map hit instead of repeated IPC + resource parsing round-trips.
// Module-level: shared between PremiumEpubReader and ContinuousEpubView (K3-007, K3-020).
const MAX_PROCESSED_CHAPTERS = isAndroid ? 3 : 5;
const MAX_PROCESSED_CHAPTER_BYTES = (isAndroid ? 16 : 64) * 1024 * 1024;
const processedChapterCache = new Map<string, Chapter>();
let processedChapterCacheBytes = 0;
// Book whose chapters are currently cached; used to drop the previous book's
// entries when the user switches books mid-session (the cache is keyed by
// bookId, so stale entries from Book A would otherwise linger behind Book B).
let cachedBookId: number | undefined = undefined;

function estimateProcessedChapterBytes(chapter: Chapter): number {
  // JS strings are UTF-16; data-URI HTML also keeps browser-side decoded
  // resources, so this is deliberately conservative rather than exact.
  return chapter.content.length * 2;
}

function getCachedChapter(bookId: number, index: number, term: string | null | undefined): Chapter | undefined {
  const key = `${bookId}:${index}:${term ?? ''}`;
  const hit = processedChapterCache.get(key);
  if (hit !== undefined) {
    // Refresh recency
    processedChapterCache.delete(key);
    processedChapterCache.set(key, hit);
  }
  return hit;
}

export async function waitForStableReaderLayout(element: HTMLElement | null): Promise<void> {
  if (!element) return;

  // Font readiness can be unavailable in older Android WebViews. Bound the
  // wait so navigation never hangs on a broken font provider.
  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready,
      new Promise<void>((resolve) => window.setTimeout(resolve, 500)),
    ]);
  }

  let previous = '';
  let stableFrames = 0;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const metrics = [
      element.scrollHeight,
      element.scrollWidth,
      element.clientHeight,
      element.clientWidth,
    ].join(':');
    if (metrics === previous) stableFrames += 1;
    else stableFrames = 0;
    previous = metrics;
    if (stableFrames >= 2) return;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
  }
}


/** Block-level tags that can anchor a paragraph-level resume position. */
const PARAGRAPH_ANCHOR_TAG_RE = /^(?:H[1-6]|P|LI|BLOCKQUOTE|PRE|FIGURE|DIV)$/;

/**
 * Direct block children of a chapter's content wrapper
 * (`premium-chapter-content`). Save and restore MUST use this identical list
 * so the recorded index resolves to the same paragraph across sessions and
 * font/device changes. Non-empty check drops spacer/wrapper divs.
 */
function getChapterBlockElements(canvas: HTMLElement, chapterIndex: number): HTMLElement[] {
  const content = canvas.querySelector<HTMLElement>(`[data-chapter-index="${chapterIndex}"] .premium-chapter-content`);
  if (!content) return [];
  const blocks: HTMLElement[] = [];
  const children = content.children;
  for (let i = 0; i < children.length; i += 1) {
    const el = children[i] as HTMLElement;
    if (!PARAGRAPH_ANCHOR_TAG_RE.test(el.tagName)) continue;
    if (!el.textContent || !el.textContent.trim()) continue;
    blocks.push(el);
  }
  return blocks;
}

/**
 * Index (in getChapterBlockElements order) of the block whose top edge is at
 * the canvas viewport top — closest while ≥ -2px — or -1 when none qualifies.
 */
function getChapterBlockAtViewportTop(canvas: HTMLElement, chapterIndex: number): number {
  const blocks = getChapterBlockElements(canvas, chapterIndex);
  if (blocks.length === 0) return -1;
  const viewTop = canvas.getBoundingClientRect().top;
  let best = -1;
  let bestTop = Number.POSITIVE_INFINITY;
  for (let i = 0; i < blocks.length; i += 1) {
    const top = blocks[i].getBoundingClientRect().top;
    if (top >= viewTop - 2 && top < bestTop) {
      bestTop = top;
      best = i;
    }
  }
  return best;
}

/** Bounded wait for visible font readiness. document.fonts.ready can hang on
 *  broken font providers, so cap it — navigation must never block. */
async function waitForVisibleFonts(timeoutMs = 500): Promise<void> {
  const fonts = document.fonts;
  if (!fonts?.ready) return;
  await Promise.race([
    fonts.ready,
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

function setCachedChapter(bookId: number, index: number, term: string | null | undefined, chapter: Chapter): void {
  const key = `${bookId}:${index}:${term ?? ''}`;
  const size = estimateProcessedChapterBytes(chapter);
  const previous = processedChapterCache.get(key);
  if (previous) {
    processedChapterCacheBytes -= estimateProcessedChapterBytes(previous);
    processedChapterCache.delete(key);
  }
  if (size > MAX_PROCESSED_CHAPTER_BYTES) return;

  while (
    processedChapterCache.size > 0 &&
    (processedChapterCache.size >= MAX_PROCESSED_CHAPTERS ||
      processedChapterCacheBytes + size > MAX_PROCESSED_CHAPTER_BYTES)
  ) {
    const oldest = processedChapterCache.keys().next().value;
    if (oldest === undefined) break;
    const oldChapter = processedChapterCache.get(oldest);
    if (oldChapter) processedChapterCacheBytes -= estimateProcessedChapterBytes(oldChapter);
    processedChapterCache.delete(oldest);
  }

  processedChapterCache.set(key, chapter);
  processedChapterCacheBytes += size;
}

export function clearProcessedChapterCache(bookId?: number): void {
  const prefix = bookId === undefined ? undefined : `${bookId}:`;
  for (const [key, chapter] of processedChapterCache) {
    if (prefix === undefined || key.startsWith(prefix)) {
      processedChapterCacheBytes -= estimateProcessedChapterBytes(chapter);
      processedChapterCache.delete(key);
    }
  }
  if (processedChapterCache.size === 0) processedChapterCacheBytes = 0;
}

/** Fetch a chapter and process its HTML, reusing the module-level LRU cache.
 * Exported so ContinuousEpubView can share the same cache (K3-007). */
export async function loadProcessedChapter(bookId: number, index: number, term?: string | null): Promise<Chapter> {
  // Book switch: drop the previous book's cached chapters before loading the
  // first chapter of the new book (per-chapter LRU caps stay intact).
  if (cachedBookId !== undefined && cachedBookId !== bookId) {
    clearProcessedChapterCache(cachedBookId);
  }
  cachedBookId = bookId;
  // Two-layer cache: the expensive resource-inlined base chapter is keyed
  // without the search term, so changing the search term reuses it and only
  // re-runs the cheap search-highlight pass. Term variants stay bounded by
  // the same byte/count eviction.
  const safeTerm = term?.trim() ? term : '';
  const termVariant = safeTerm ? getCachedChapter(bookId, index, safeTerm) : undefined;
  if (termVariant !== undefined) return termVariant;

  const base = getCachedChapter(bookId, index, '');
  if (base !== undefined) {
    if (!safeTerm) return base;
    const highlighted: Chapter = { ...base, content: applySearchHighlight(base.content, safeTerm) };
    setCachedChapter(bookId, index, safeTerm, highlighted);
    return highlighted;
  }

  const chapter = await api.getBookChapter(bookId, index);
  const processed = await processEpubHtml(bookId, chapter.content);
  const processedChapter: Chapter = { ...chapter, content: processed };
  // Never cache empty chapters — the caller throws on them, so a cached empty
  // string would only poison the LRU slot.
  if (chapter.content && chapter.content.trim().length > 0) {
    setCachedChapter(bookId, index, '', processedChapter);
    if (safeTerm) {
      const highlighted: Chapter = { ...processedChapter, content: applySearchHighlight(processed, safeTerm) };
      setCachedChapter(bookId, index, safeTerm, highlighted);
      return highlighted;
    }
  }
  return processedChapter;
}

export function PremiumEpubReader({ bookPath, bookId, readerContent, onClose }: PremiumEpubReaderProps) {
  // State management
  const isFocusMode = useReaderUIStore(state => state.isFocusMode);
  const toggleFocusMode = useReaderUIStore(state => state.toggleFocusMode);
  const setSidebarTab = useReaderUIStore(state => state.setSidebarTab);
  const setPendingSearchQuery = useReaderUIStore(state => state.setPendingSearchQuery);
  const isTopBarShortcutOnly = useReaderUIStore(state => state.isTopBarShortcutOnly);
  const setTopBarVisible = useReaderUIStore(state => state.setTopBarVisible);
  const toggleSidebar = useReaderUIStore(state => state.toggleSidebar);
  const isSidebarDocked = useReaderUIStore(state => state.isSidebarDocked);
  const isQuickFindOpen = useReaderUIStore(state => state.isQuickFindOpen);
  const setQuickFindOpen = useReaderUIStore(state => state.setQuickFindOpen);
  const setQuickSettingsOpen = useReaderUIStore(state => state.setQuickSettingsOpen);
  const setScrollProgress = useReaderUIStore(state => state.setScrollProgress);
  const scrollProgress = useReaderUIStore(state => state.scrollProgress);

  // Android bottom scrubber & left-edge brightness drag state
  const [androidScrubIndex, setAndroidScrubIndex] = useState<number | null>(null);
  const isAndroidScrubbingRef = useRef(false);
  const brightnessDragRef = useRef<{ startY: number; startBrightness: number; active: boolean } | null>(null);
  const [brightnessHudValue, setBrightnessHudValue] = useState<number | null>(null);

  // Desktop Ctrl+F Quick Find state
  const [quickFindQuery, setQuickFindQuery] = useState('');
  const [quickFindMatchCount, setQuickFindMatchCount] = useState(0);
  const [quickFindActiveIndex, setQuickFindActiveIndex] = useState(0);
  const quickFindInputRef = useRef<HTMLInputElement>(null);
  const quickFindMarksRef = useRef<HTMLElement[]>([]);
  // Read the startFromBeginning flag from the global reader store.
  // This survives ReaderLayout's openBook call that would otherwise overwrite readerContent.
  const startFromBeginning = useReaderStore(state => state.startFromBeginning);
  const setStartFromBeginning = useReaderStore(state => state.setStartFromBeginning);
  const explicitResumeTarget = useReaderStore(state => state.explicitResumeTarget);
  const setExplicitResumeTarget = useReaderStore(state => state.setExplicitResumeTarget);

  const readingSettings = useReadingSettings();
  const {
    theme,
    width,
    twoPageView,
    isPaginated,
    continuousFlow,
    toggleTwoPageView,
    pageFlipEnabled,
    pageFlipSpeed,
    animationStyle,
    fontSize,
    uiScale,
    margin,
    paperTextureIntensity,
    marginaliaEnabled,
    deckledEdgesEnabled,
    collectorFrame,
    focusVignette,
    rhythmBeads,
  } = readingSettings;

  useEffect(() => {
    applyAllSettingsToDOM(readingSettings);
  }, [readingSettings]);
  const isDoodleMode = useDoodleStore(state => state.isDoodleMode);
  const toggleDoodleMode = useDoodleStore(state => state.toggleDoodleMode);
  const setActivePage = useDoodleStore(state => state.setActivePage);
  const autoAdvance = usePreferencesStore(state => state.preferences?.tts?.autoAdvance ?? true);

  useReadingSession(bookId);

  // Book state
  const initialTargetIndex = (() => {
    const target = useReaderStore.getState().explicitResumeTarget;
    if (target && target.bookId === bookId && typeof target.chapterIndex === 'number') {
      return target.chapterIndex;
    }
    return 0;
  })();

  const [metadata, setMetadata] = useState<BookMetadata | null>(null);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [currentChapter, setCurrentChapter] = useState<Chapter | null>(null);
  const [currentIndex, setCurrentIndex] = useState(initialTargetIndex);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchHighlight, setSearchHighlight] = useState<string | null>(null); // NEW: Store search term for highlighting
  const [continuousNavKey, setContinuousNavKey] = useState(0);

  // Next-Gen Reader Features State (Cartography, Spaced Repetition, Multi-POV Arc)
  const [isMapHUDOpen, setIsMapHUDOpen] = useState(false);
  const [isVocabModalOpen, setIsVocabModalOpen] = useState(false);
  const [activePovCharacter, setActivePovCharacter] = useState<string | null>(null);
  const [povChapterIndices, setPovChapterIndices] = useState<number[]>([]);

  const [bookWords, setBookWords] = useState(0);
  const [flowWords, setFlowWords] = useState(0);
  const seenCounts = useRef(new Map<number,number>());
  useEffect(() => {
    let active = true;
    setBookWords(0);
    seenCounts.current.clear();
    api.getBook(bookId).then(book => {
      if (active) setBookWords(book?.word_count || 0);
    }).catch(() => {});
    return () => { active = false; };
  }, [bookId]);
  const chapterWordCount = useMemo(() => {
    if (continuousFlow && flowWords) return flowWords;
    return countWordsFromHtml(currentChapter?.content);
  }, [currentChapter?.content, continuousFlow, flowWords]);
  const totalBookWords = useMemo(() => {
    const chapters = metadata?.total_chapters || 1;
    if (bookWords > 0) return bookWords;
    const samples = [...seenCounts.current.values()];
    const average = samples.length ? samples.reduce((sum,n) => sum+n,0)/samples.length : 2200;
    return Math.round(chapters * average);
  }, [bookWords, metadata?.total_chapters, chapterWordCount, currentIndex]);
  useEffect(() => {
    if (chapterWordCount > 100) seenCounts.current.set(currentIndex, chapterWordCount);
  }, [currentIndex,chapterWordCount]);

  const chapterProgressFraction = useMemo(() => {
    return Math.max(0, Math.min(1, (scrollProgress || 0) / 100));
  }, [scrollProgress]);

  // Notify sleep timer when chapter changes (for 'end-of-chapter' bedtime mode)
  const prevChapterIndexRef = useRef(currentIndex);
  useEffect(() => {
    if (prevChapterIndexRef.current !== currentIndex) {
      prevChapterIndexRef.current = currentIndex;
      useSleepTimerStore.getState().notifyChapterChanged();
    }
  }, [currentIndex]);

  // Desktop power-user features: Fullscreen, cursor auto-hide, and footnote popover
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  const [cursorHidden, setCursorHidden] = useState(false);
  const cursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeFootnote, setActiveFootnote] = useState<{
    title: string;
    content: string;
    anchorRect: DOMRect;
    targetId: string | null;
  } | null>(null);

  // Auto-hide mouse cursor after 2.5s of inactivity when in Focus Mode or Fullscreen
  useEffect(() => {
    if (!isFocusMode && !isFullscreen) {
      setCursorHidden(false);
      if (cursorTimerRef.current) {
        clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
      return;
    }

    const resetCursorTimer = () => {
      setCursorHidden(false);
      if (cursorTimerRef.current) {
        clearTimeout(cursorTimerRef.current);
      }
      cursorTimerRef.current = setTimeout(() => {
        setCursorHidden(true);
      }, 2500);
    };

    resetCursorTimer();
    window.addEventListener('mousemove', resetCursorTimer, { passive: true });
    window.addEventListener('mousedown', resetCursorTimer, { passive: true });
    window.addEventListener('keydown', resetCursorTimer, { passive: true });

    return () => {
      window.removeEventListener('mousemove', resetCursorTimer);
      window.removeEventListener('mousedown', resetCursorTimer);
      window.removeEventListener('keydown', resetCursorTimer);
      if (cursorTimerRef.current) {
        clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
    };
  }, [isFocusMode, isFullscreen]);

  // Refs
  const canvasRef = useRef<HTMLDivElement>(null);
  const contentContainerRef = useRef<HTMLDivElement>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const cancelTurn = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancelTurn.current?.(), [bookId, continuousFlow, animationStyle, pageFlipEnabled]);
  const liftPage = useCallback((forward: boolean) => {
    cancelTurn.current?.();
    const canvas = canvasRef.current;
    if (canvas) cancelTurn.current = turnPaper(canvas, forward, useReadingSettings.getState());
  }, []);
  const pageFlipRef = useRef<PageFlipHandle>(null);
  const returnPlace = useRef<ReadingPlace | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const pendingPlace = useRef<ReadingPlace | null>(null);
  const livePlace = useRef<ReadingPlace | null>(null);
  const [flowSnippet, setFlowSnippet] = useState<string>();
  const [continuousTarget, setContinuousTarget] = useState<ReadingPlace | null>(null);
  const scrollPositionsRef = useRef<Map<number, number>>(new Map());
  /** Parallel per-chapter paragraph anchor (block index at viewport top). Kept
   *  separate so scrollPositionsRef's `Map<number, number>` shape (and every
   *  existing consumer of it) stays untouched. */
  const blockPositionsRef = useRef<Map<number, number>>(new Map());
  /** Keep the per-chapter scroll map bounded on long books. */
  const rememberScrollPosition = (index: number, ratio: number, blockIndex?: number): void => {
    const map = scrollPositionsRef.current;
    if (map.has(index)) map.delete(index);
    map.set(index, ratio);
    while (map.size > 100) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
      blockPositionsRef.current.delete(oldest);
    }
    if (blockIndex === undefined) return;
    if (blockIndex >= 0) blockPositionsRef.current.set(index, blockIndex);
    else blockPositionsRef.current.delete(index);
  };
  const currentIndexRef = useRef(initialTargetIndex);
  const metadataRef = useRef<BookMetadata | null>(null);
  const loadChapterRef = useRef<(index: number, highlightTerm?: string | null, initialScrollRatio?: number) => Promise<void>>(async () => { });
  const chapterRequestRef = useRef(0);
  const chapterLoadInFlightRef = useRef(false);

  const previousDoodleChapterRef = useRef<number | null>(null);
  /** Guards the "Resuming reading" toast so it fires at most once per mount,
   *  even if the init useEffect re-runs due to unstable dep references. */
  const hasShownResumeToastRef = useRef(false);

  // Preloaded chapter content for page flip
  const [nextChapterContent, setNextChapterContent] = useState<string | null>(null);
  const [prevChapterContent, setPrevChapterContent] = useState<string | null>(null);

  // Active chapter bookmark & annotations state
  const [isCurrentChapterBookmarked, setIsCurrentChapterBookmarked] = useState(false);
  const [currentAnnotations, setCurrentAnnotations] = useState<Annotation[]>([]);

  const checkBookmark = useCallback(async () => {
    if (!bookId) return;
    try {
      const annotations = await api.getAnnotations(bookId);
      setCurrentAnnotations(annotations);
      const chapterLoc = `chapter_${currentIndexRef.current}`;
      const isBookmarked = annotations.some(
        (a) => a.annotationType === 'bookmark' && a.location === chapterLoc
      );
      setIsCurrentChapterBookmarked(isBookmarked);
    } catch {
      // Ignore
    }
  }, [bookId]);

  useEffect(() => {
    checkBookmark();
  }, [currentIndex, checkBookmark]);

  useEffect(() => {
    return onAnnotationsChanged(checkBookmark);
  }, [checkBookmark]);

  // ────────────────────────────────────────────────────────────
  // READER THEME — scoped to this container, not global <html>
  // ────────────────────────────────────────────────────────────
  const loadChapter = useCallback(async (
    index: number,
    highlightTerm?: string | null,
    initialScrollRatioOrSnippet?: number | string | null,
    targetSnippetParam?: string | null
  ) => {
    const initialScrollRatio = typeof initialScrollRatioOrSnippet === 'number' ? initialScrollRatioOrSnippet : undefined;
    const targetSnippet = typeof initialScrollRatioOrSnippet === 'string'
      ? initialScrollRatioOrSnippet
      : (targetSnippetParam || undefined);

    if (chapterLoadInFlightRef.current) return;
    const target = pendingPlace.current?.chapter === index ? pendingPlace.current : null;
    pendingPlace.current = null;
    // If navigating to a scene within the already loaded chapter, immediately trigger scroll
    if (!continuousFlow && index === currentIndexRef.current && canvasRef.current && (highlightTerm?.trim() || targetSnippet?.trim())) {
      const isHoriz = canvasRef.current.classList.contains('premium-reading-canvas--paginated') ||
                      canvasRef.current.classList.contains('premium-reading-canvas--two-page');
      scrollCanvasToSearchTerm(canvasRef.current, targetSnippet || highlightTerm || '', {
        isHorizontal: isHoriz,
        targetSnippet,
        searchTerm: highlightTerm,
      });
    }

    const requestToken = ++chapterRequestRef.current;
    chapterLoadInFlightRef.current = true;

    try {
      setIsLoading(true);

      // Save current scroll position before navigating away
      if (canvasRef.current && currentChapter) {
        const isHoriz = canvasRef.current.classList.contains('premium-reading-canvas--paginated') ||
                        canvasRef.current.classList.contains('premium-reading-canvas--two-page');
        if (isHoriz) {
          const { scrollLeft, scrollWidth, clientWidth } = canvasRef.current;
          const scrollRatio = scrollWidth > clientWidth ? scrollLeft / (scrollWidth - clientWidth) : 0;
          rememberScrollPosition(currentIndex, scrollRatio);
        } else {
          const { scrollTop, scrollHeight, clientHeight } = canvasRef.current;
          const scrollRatio = scrollHeight > clientHeight ? scrollTop / (scrollHeight - clientHeight) : 0;
          const blockIndex = getChapterBlockAtViewportTop(canvasRef.current, currentIndex);
          rememberScrollPosition(currentIndex, scrollRatio, blockIndex >= 0 ? blockIndex : undefined);
        }
      }

      // Update search highlight state
      if (highlightTerm !== undefined) {
        setSearchHighlight(highlightTerm);
      }

      const termToHighlight = highlightTerm !== undefined ? highlightTerm : searchHighlight;
      const chapter = await loadProcessedChapter(bookId, index, termToHighlight);
      if (requestToken !== chapterRequestRef.current) return;

      let effectiveIndex = index;
      let effectiveChapter = chapter;

      // If chapter has zero readable or visual content (empty splash/root stubs, whitespace-only),
      // look ahead/back for the nearest non-blank chapter so the user never lands on a blank page.
      if (isChapterHtmlBlank(effectiveChapter.content) && metadata && metadata.total_chapters > 1) {
        const direction = (initialScrollRatio !== undefined && initialScrollRatio > 0.5) ? -1 : 1;
        let candidateIdx = effectiveIndex + direction;
        while (candidateIdx >= 0 && candidateIdx < metadata.total_chapters) {
          try {
            const candidate = await loadProcessedChapter(bookId, candidateIdx, termToHighlight);
            if (!isChapterHtmlBlank(candidate.content)) {
              effectiveChapter = candidate;
              effectiveIndex = candidateIdx;
              break;
            }
          } catch {
            // continue seeking
          }
          candidateIdx += direction;
        }
      }

      if (isChapterHtmlBlank(effectiveChapter.content)) {
        effectiveChapter = {
          ...effectiveChapter,
          content: `<div class="epub-empty-book-notice" style="display:flex;align-items:center;justify-content:center;min-height:50vh;color:var(--text-secondary);font-size:15px;text-align:center;padding:2rem;"><p>This chapter does not contain any readable content.</p></div>`,
        };
      }

      const processedChapter = effectiveChapter;

      if (currentChapter && effectiveIndex !== currentIndex && !target && !termToHighlight &&
          !targetSnippet && initialScrollRatio !== undefined) {
        liftPage(effectiveIndex > currentIndex);
      }
      setCurrentChapter(processedChapter);
      setFlowWords(0);
      setCurrentIndex(effectiveIndex);
      currentIndexRef.current = effectiveIndex;
      if (continuousFlow) {
        setContinuousNavKey(k => k + 1);
      }
      setIsLoading(false);

      const ratio = initialScrollRatio ?? scrollPositionsRef.current.get(effectiveIndex) ?? 0;
      const place = target?.chapter === effectiveIndex ? target : { chapter: effectiveIndex, ratio };
      livePlace.current = place;
      setContinuousTarget(target);
      setFlowSnippet(targetSnippet);
      rememberScrollPosition(effectiveIndex, ratio);
      setScrollProgress(ratio * 100);
      const total = metadataRef.current?.total_chapters ?? metadata?.total_chapters;
      if (!returnPlace.current && total && !target) {
        const location = encodePlace(place);
        const cfi = `epubcfi(/0/${effectiveIndex}!/scroll/${ratio.toFixed(6)})`;
        await api.saveReadingProgress(bookId, location, 100 * (effectiveIndex + ratio) / total,
          undefined, undefined, cfi).catch(() => {});
      }

      // ContinuousEpubView owns scrolling and search-term jumping when continuousFlow is enabled.
      if (!continuousFlow) {
        // React may not have committed the canvas when the renderer resolves.
        // Force layout before asking fonts.ready so the visible faces are queued.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (requestToken !== chapterRequestRef.current) return;
        canvasRef.current?.getBoundingClientRect();
        await waitForStableReaderLayout(canvasRef.current);
        if (requestToken !== chapterRequestRef.current) return;

        // Fonts can swap in after the first stability pass (late @font-face
        // loads — worst on resume in continuous flow). Re-check visible font
        // readiness before the FIRST ratio apply; short timeout, same bound as
        // waitForStableReaderLayout, so navigation never hangs.
        await waitForVisibleFonts();
        if (requestToken !== chapterRequestRef.current) return;

        const canvas = canvasRef.current;
        if (canvas) {
          const isHoriz = canvas.classList.contains('premium-reading-canvas--paginated') ||
                          canvas.classList.contains('premium-reading-canvas--two-page');

          const isPendingAnnotation = Boolean(useReaderUIStore.getState().pendingAnnotationId);
          if (!isPendingAnnotation && !termToHighlight && !targetSnippet) {
            if (initialScrollRatio !== undefined) {
              if (isHoriz) {
                canvas.scrollLeft = initialScrollRatio * Math.max(0, canvas.scrollWidth - canvas.clientWidth);
              } else {
                canvas.scrollTop = initialScrollRatio * Math.max(0, canvas.scrollHeight - canvas.clientHeight);
              }
            } else {
              const savedPos = scrollPositionsRef.current.get(index);
              if (savedPos && savedPos > 0) {
                if (isHoriz) {
                  canvas.scrollLeft = savedPos * Math.max(0, canvas.scrollWidth - canvas.clientWidth);
                } else {
                  canvas.scrollTop = savedPos * Math.max(0, canvas.scrollHeight - canvas.clientHeight);
                }
              } else if (isHoriz) {
                canvas.scrollLeft = 0;
              } else {
                canvas.scrollTop = 0;
              }
            }
          }

          // Paragraph-anchor restore: after the ratio is applied, additionally
          // center the remembered block (index into getChapterBlockElements).
          // Bounded retries absorb late font swaps / late-mounting content; a
          // missing or out-of-range block silently falls back to the ratio scroll.
          if (!isPendingAnnotation && !termToHighlight && !targetSnippet && target?.offset !== undefined) {
            restorePlace(canvas, target);
            // A cold font cache can change the column count after first paint.
            // Never pull a reader back once they start navigating.
            const left = canvas.scrollLeft, top = canvas.scrollTop;
            window.setTimeout(() => {
              if (requestToken !== chapterRequestRef.current || canvasRef.current !== canvas ||
                  canvas.scrollLeft !== left || canvas.scrollTop !== top) return;
              restorePlace(canvas,target);
            }, 400);
          } else if (!isPendingAnnotation && !termToHighlight && !targetSnippet && !isHoriz && target) {
            const requestedBlock = blockPositionsRef.current.get(index);
            if (requestedBlock !== undefined && requestedBlock >= 0) {
              void (async () => {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                  const canv = canvasRef.current;
                  if (!canv || canv.clientHeight <= 0) return;
                  const blocks = getChapterBlockElements(canv, index);
                  const target = blocks[requestedBlock];
                  if (target) {
                    const canvasRect = canv.getBoundingClientRect();
                    const elRect = target.getBoundingClientRect();
                    const delta = (elRect.top - canvasRect.top) - (canv.clientHeight / 2) + (elRect.height / 2);
                    canv.scrollBy({ top: Math.round(delta), behavior: 'instant' });
                    return;
                  }
                  await new Promise<void>((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 60)));
                }
              })();
            }
          }
        }

        // If we have a highlight term or target snippet, scroll to matching dialogue line/block after content renders
        const effectiveSearchTarget = targetSnippet || termToHighlight;
        if (effectiveSearchTarget) {
          let attempts = 0;
          const scrollToSearch = () => {
            if (requestToken !== chapterRequestRef.current) return;
            const canvas = canvasRef.current;
            if (!canvas) return;
            const isHoriz = canvas.classList.contains('premium-reading-canvas--paginated') ||
                            canvas.classList.contains('premium-reading-canvas--two-page');

            const scrolled = scrollCanvasToSearchTerm(canvas, effectiveSearchTarget, {
              isHorizontal: isHoriz,
              targetSnippet,
              searchTerm: termToHighlight,
            });
            if (!scrolled && attempts < 20) {
              attempts++;
              setTimeout(scrollToSearch, 50);
            } else if (scrolled && attempts === 0) {
              // Post-layout settlement: re-check alignment at 160ms and 360ms to absorb late font/image layout shifts
              setTimeout(() => {
                if (requestToken !== chapterRequestRef.current) return;
                const c = canvasRef.current;
                if (c) {
                  scrollCanvasToSearchTerm(c, effectiveSearchTarget, {
                    isHorizontal: isHoriz,
                    targetSnippet,
                    searchTerm: termToHighlight,
                  });
                }
              }, 160);
            }
          };

          requestAnimationFrame(() => {
            setTimeout(scrollToSearch, 30);
          });
        }
      }
    } catch (err) {
      if (requestToken === chapterRequestRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to load chapter');
        setIsLoading(false);
      }
    } finally {
      if (requestToken === chapterRequestRef.current) {
        chapterLoadInFlightRef.current = false;
      }
    }
  }, [bookId, currentChapter, currentIndex, metadata, searchHighlight, continuousFlow, liftPage]);

  useEffect(() => {
    loadChapterRef.current = loadChapter;
  }, [loadChapter]);

  // Keep the latest theme in a ref so the callback ref below can apply it the
  // moment the reader container node attaches (initial mount, remount, or a
  // null→node transition caused by chapter loads / error state).
  const latestThemeRef = useRef(theme);
  useEffect(() => {
    latestThemeRef.current = theme;
  }, [theme]);

  const setReaderContainerNode = useCallback((node: HTMLDivElement | null) => {
    readerContainerRef.current = node;
    if (node) {
      applyReaderThemeToElement(node, latestThemeRef.current);
      syncReaderStatusBar(latestThemeRef.current);
    }
  }, []);

  // Apply on theme change only — no cleanup, so an apply can never strip the
  // theme while the container is temporarily detached (which left light
  // content while settings still reported e.g. 'black').
  useEffect(() => {
    const el = readerContainerRef.current;
    if (el) {
      applyReaderThemeToElement(el, theme);
      // Android: match the system-bar strip to the reading surface (paper
      // color) — PremiumEpubReader applies its theme directly (not via the
      // useReaderTheme hook), so the sync must be wired here explicitly.
      syncReaderStatusBar(theme);
    }
  }, [theme]);

  // Unmount-only cleanup.
  useEffect(() => () => {
    const el = readerContainerRef.current;
    if (el) removeReaderThemeFromElement(el);
    restoreAppStatusBar();
  }, []);

  // ────────────────────────────────────────────────────────────
  // AUTO-HIDE TOP BAR LOGIC
  // ────────────────────────────────────────────────────────────
  
  // Initial visibility and Focus mode override
  useEffect(() => {
    if (isFocusMode || isTopBarShortcutOnly) {
      setTopBarVisible(false);
    } else {
      setTopBarVisible(true);
    }
  }, [isFocusMode, setTopBarVisible, isTopBarShortcutOnly]);

  // Auto-hide the top bar 2s after it appears (user request).
  const isTopBarVisible = useReaderUIStore(state => state.isTopBarVisible);
  const isSidebarOpen = useReaderUIStore(state => state.isSidebarOpen);
  const [isPointerOverTopBar, setIsPointerOverTopBar] = useState(false);

  // ReaderSettings keeps its open state locally inside ReaderTopBar, so detect
  // the mounted panel (desktop dropdown or mobile sheet) to keep the bar pinned
  // while the user is inside the settings dialog — on all platforms.
  const [isReaderSettingsOpen, setIsReaderSettingsOpen] = useState(false);
  useEffect(() => {
    const check = () => {
      const open = Boolean(
        document.querySelector('.premium-settings-panel, [role="dialog"], [data-radix-portal]')
      );
      setIsReaderSettingsOpen(prev => (prev === open ? prev : open));
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // Single shared schedule-hide helper — every trigger (visibility flip,
  // pointer leave, sidebar/settings close) routes through it.
  const topBarHideTimerRef = useRef<number | null>(null);
  const cancelTopBarHide = useCallback(() => {
    if (topBarHideTimerRef.current !== null) {
      clearTimeout(topBarHideTimerRef.current);
      topBarHideTimerRef.current = null;
    }
  }, []);
  const scheduleTopBarHide = useCallback(() => {
    cancelTopBarHide();
    topBarHideTimerRef.current = window.setTimeout(() => {
      topBarHideTimerRef.current = null;
      setTopBarVisible(false);
    }, 2000);
  }, [cancelTopBarHide, setTopBarVisible]);

  // Skip auto-hide while the sidebar, the settings dialog, or the pointer
  // (desktop hover over the top bar / its dropdowns) is active; re-arm 2s
  // after they clear.
  useEffect(() => {
    if (!isTopBarVisible || isSidebarOpen || isReaderSettingsOpen || isPointerOverTopBar || isMapHUDOpen || isVocabModalOpen) {
      cancelTopBarHide();
      return;
    }
    scheduleTopBarHide();
    return cancelTopBarHide;
  }, [isTopBarVisible, isSidebarOpen, isReaderSettingsOpen, isPointerOverTopBar, isMapHUDOpen, isVocabModalOpen, scheduleTopBarHide, cancelTopBarHide]);

  // Automatically hide reader top bar when Cartography HUD or Vocabulary Review modal opens
  useEffect(() => {
    if (isMapHUDOpen || isVocabModalOpen) {
      setTopBarVisible(false);
    }
  }, [isMapHUDOpen, isVocabModalOpen, setTopBarVisible]);

  // ────────────────────────────────────────────────────────────
  // SCROLL PROGRESS TRACKING (optimized)
  // ────────────────────────────────────────────────────────────
  const saveScrollProgressRef = useRef<number | null>(null);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  // Preserve the last settled text offset through reflow. Reopening the
  // chapter here would measure the new layout and overwrite the old position.
  const reflowing = useRef(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || isLoading || !currentChapter) return;
    let timer = 0;
    let measurement = 0;
    let generation = 0;
    const capture = () => {
      if (reflowing.current || chapterLoadInFlightRef.current) return;
      livePlace.current = capturePlace(canvas,currentIndexRef.current);
    };
    const onScroll = () => {
      clearTimeout(measurement);
      measurement = window.setTimeout(capture, 100);
    };
    const cancel = () => {
      generation++;
      clearTimeout(timer);
      reflowing.current = false;
    };
    const reflow = () => {
      cancel();
      clearTimeout(measurement);
      const place = livePlace.current;
      if (!place || chapterLoadInFlightRef.current) return;
      reflowing.current = true;
      const id = generation;
      timer = window.setTimeout(async () => {
        await waitForVisibleFonts();
        if (generation !== id) return;
        if (!chapterLoadInFlightRef.current && canvasRef.current === canvas) restorePlace(canvas,place);
        reflowing.current = false;
        onScroll();
      }, 120);
    };
    const orientation = window.matchMedia('(orientation: portrait)');
    window.addEventListener('resize',reflow);
    orientation.addEventListener('change',reflow);
    canvas.addEventListener('scroll',onScroll,{passive:true});
    canvas.addEventListener('touchstart',cancel,{passive:true});
    canvas.addEventListener('wheel',cancel,{passive:true});
    if (!chapterLoadInFlightRef.current && !searchHighlight) reflow();
    const initialMeasurement = window.setTimeout(capture,650);
    return () => {
      cancel();
      clearTimeout(initialMeasurement);
      clearTimeout(measurement);
      window.removeEventListener('resize',reflow);
      orientation.removeEventListener('change',reflow);
      canvas.removeEventListener('scroll',onScroll);
      canvas.removeEventListener('touchstart',cancel);
      canvas.removeEventListener('wheel',cancel);
    };
  },[readingSettings,currentChapter,isLoading,isSidebarDocked && isSidebarOpen]);

  useEffect(() => {
    metadataRef.current = metadata;
  }, [metadata]);

  const flushProgressNow = useCallback(() => {
    if (returnPlace.current || reflowing.current || chapterLoadInFlightRef.current || !metadataRef.current) return;
    const totalChapters = metadataRef.current?.total_chapters ?? 1;
    const canvas = canvasRef.current;
    const place = canvas ? capturePlace(canvas, currentIndexRef.current) : livePlace.current;
    if (!place) return;
    const {chapter: chapterIndex, ratio: scrollRatio} = place;
    livePlace.current = place;
    const blockIndex = canvas && !canvas.matches('.premium-reading-canvas--paginated,.premium-reading-canvas--two-page')
      ? getChapterBlockAtViewportTop(canvas,chapterIndex) : -1;
    rememberScrollPosition(chapterIndex,scrollRatio,blockIndex);
    const progressPercent = ((chapterIndex + scrollRatio) / totalChapters) * 100;
    const loc = encodePlace(place,blockIndex);
    const cfi = `epubcfi(/0/${chapterIndex}!/scroll/${scrollRatio.toFixed(6)})`;

    api.saveReadingProgress(bookId, loc, Math.min(100, progressPercent), undefined, undefined, cfi).catch(() => { });
  }, [bookId]);

  // A reference is a temporary excursion. Nested lookups keep the first origin.
  const beginPreview = useCallback(() => {
    if (!returnPlace.current && canvasRef.current) {
      flushProgressNow();
      returnPlace.current = livePlace.current ?? capturePlace(canvasRef.current, currentIndexRef.current);
      setPreviewing(true);
    }
  }, [flushProgressNow]);
  const explore = (index: number, term?: string | null, snippet?: string | null) => {
    if (chapterLoadInFlightRef.current) return;
    beginPreview();
    void loadChapter(index, term ?? null, snippet);
  };
  const endPreview = async (stay: boolean) => {
    const origin = returnPlace.current;
    if (!origin || chapterLoadInFlightRef.current) return;
    if (!stay) {
      setQuickFindOpen(false);
      pendingPlace.current = origin;
      await loadChapter(origin.chapter, null, origin.ratio);
    }
    returnPlace.current = null;
    setPreviewing(false);
    if (stay) flushProgressNow();
  };

  const handleScroll = useMemo(() => {
    let ticking = false;
    let lastUpdateTime = 0;
    const UPDATE_INTERVAL = 150;
    let lastScrollTop = 0;

    return () => {
      const now = Date.now();

      if (!ticking && (now - lastUpdateTime) >= UPDATE_INTERVAL) {
        requestAnimationFrame(() => {
          const canvas = canvasRef.current;
          if (canvas) {
            const scrollTop = canvas.scrollTop;

            if (!isFocusMode && !isTopBarShortcutOnly && !isPointerOverTopBar) {
              const uiState = useReaderUIStore.getState();
              if (!uiState.isSidebarOpen && !document.querySelector('.premium-settings-panel, [role="dialog"]')) {
                if (scrollTop > lastScrollTop + 60) {
                  setTopBarVisible(false);
                } else if (scrollTop < lastScrollTop - 30) {
                  setTopBarVisible(true);
                }
              }
            }
            lastScrollTop = scrollTop;

            const isPag = canvas.classList.contains('premium-reading-canvas--paginated') ||
                          canvas.classList.contains('premium-reading-canvas--two-page');
            const scrollHeight = canvas.scrollHeight;
            const clientHeight = canvas.clientHeight;
            
            let progress = 0;
            if (isPag) {
              const { scrollLeft, scrollWidth, clientWidth } = canvas;
              progress = scrollWidth > clientWidth ? (scrollLeft / (scrollWidth - clientWidth)) * 100 : 0;
            } else {
              progress = scrollHeight > clientHeight ? (scrollTop / (scrollHeight - clientHeight)) * 100 : 0;
            }
            if (continuousFlow) {
              const el = canvas.querySelector<HTMLElement>(`[data-chapter-index="${currentIndexRef.current}"]`);
              if (el) progress = 100 * (canvas.getBoundingClientRect().top - el.getBoundingClientRect().top) / Math.max(1, el.scrollHeight);
            }
            setScrollProgress(Math.min(100, Math.max(0, progress)));
            lastUpdateTime = Date.now();

            if (saveScrollProgressRef.current) {
              clearTimeout(saveScrollProgressRef.current);
            }
            // Save via flushProgressNow: Reads chapter index from a ref to prevent delayed timers from writing stale progress.
            saveScrollProgressRef.current = window.setTimeout(() => {
              saveScrollProgressRef.current = null;
              flushProgressNow();
            }, 2000);
          }
          ticking = false;
        });
        ticking = true;
      }
    };
  }, [continuousFlow, setScrollProgress, isFocusMode, isTopBarShortcutOnly, setTopBarVisible, flushProgressNow]);


  // ────────────────────────────────────────────────────────────
  // BOOK LOADING
  // ────────────────────────────────────────────────────────────
  useEffect(() => {
    const run = async () => {
      try {
        setIsLoading(true);
        setError(null);

        const bookMetadata = await api.openBookRenderer(bookId, bookPath, 'epub');
        setMetadata(bookMetadata);

        // Load the TOC so the top bar can show the real chapter the user is in
        api.getBookToc(bookId).then(setToc).catch(() => setToc([]));

        // Restore chapter + scroll.
        // Priority:
        // 1) explicit one-shot target from resume prompt (exact intent)
        // 2) persisted DB progress
        // Skip all restore if user chose "Start from beginning".
        let startIndex = 0;
        let textOffset: number | undefined;
        let savedScrollRatio = 0;
        let savedBlockIndex: number | null = null;
        // Read from the live store — NOT from the closed-over React state. On
        // Android WebView the component can mount and this effect can fire before
        // Zustand has propagated the updated values to the component's reactive
        // closure, causing annotation jumps and resume targets to be silently
        // discarded. getState() always reflects the latest committed store value.
        const liveState = useReaderStore.getState();
        const skipRestore = liveState.startFromBeginning;

        const normalizeChapterIndex = (rawIdx: number): number | null => {
          if (Number.isNaN(rawIdx)) return null;

          // Preferred: zero-based index
          if (rawIdx >= 0 && rawIdx < bookMetadata.total_chapters) {
            return rawIdx;
          }

          // Legacy compatibility: one-based index
          if (rawIdx > 0 && rawIdx <= bookMetadata.total_chapters) {
            return rawIdx - 1;
          }

          return null;
        };

        // Consume start-over flag immediately so it doesn't leak into future opens.
        if (skipRestore) {
          setStartFromBeginning(false);
        }

        if (!skipRestore) {
          // Also read explicitResumeTarget from live state for same reason.
          const liveTarget = liveState.explicitResumeTarget;
          const directTarget = liveTarget?.bookId === bookId ? liveTarget : null;

          if (directTarget) {
            const normalized = normalizeChapterIndex(directTarget.chapterIndex);
            if (normalized !== null) {
              startIndex = normalized;
            }
            textOffset = directTarget.textOffset;
            const ratio = directTarget.scrollRatio;
            if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
              savedScrollRatio = ratio;
            }
            // One-shot target consumed.
            setExplicitResumeTarget(null);
          } else {
            try {
              const progress = await api.getReadingProgress(bookId);
              if (progress) {
                const fallbackFromLocation = () => {
                  if (!progress.currentLocation) return { chapter: null as number | null, scroll: null as number | null, block: null as number | null };
                  // Legacy location format: "chapter_N" or "chapter_N:scroll_R";
                  // paragraph anchors are appended as ":b<blockIndex>" (absent
                  // in older saves — those fall back to ratio-only restore).
                  const parts = progress.currentLocation.split(':');

                  let chapter: number | null = null;
                  if (parts[0].startsWith('chapter_')) {
                    const idx = parseInt(parts[0].replace('chapter_', ''), 10);
                    chapter = normalizeChapterIndex(idx);
                  }

                  let scroll: number | null = null;
                  if (parts[1]?.startsWith('scroll_')) {
                    const ratio = parseFloat(parts[1].replace('scroll_', ''));
                    if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
                      scroll = ratio;
                    }
                  }

                  let block: number | null = null;
                  if (parts[2]?.startsWith('b')) {
                    const b = parseInt(parts[2].slice(1), 10);
                    if (!Number.isNaN(b) && b >= 0) block = b;
                  }

                  return { chapter, scroll, block };
                };

                let cfiChapter: number | null = null;
                let cfiScroll: number | null = null;

                // Prefer CFI-based restore for precision.
                // Fill missing parts from currentLocation fallback when needed.
                if (progress.cfiLocation?.startsWith('epubcfi(') && progress.cfiLocation.endsWith(')')) {
                  const cfiInner = progress.cfiLocation.slice(8, -1);
                  const cfiParts = cfiInner.split('!/');
                  if (cfiParts.length === 2) {
                    const pathParts = cfiParts[0].split('/').filter(Boolean);
                    if (pathParts.length >= 2) {
                      const idx = parseInt(pathParts[1], 10);
                      cfiChapter = normalizeChapterIndex(idx);
                    }

                    const scrollMatch = cfiParts[1].match(/^scroll\/([0-9.]+)/);
                    if (scrollMatch) {
                      const ratio = parseFloat(scrollMatch[1]);
                      if (!Number.isNaN(ratio) && ratio >= 0 && ratio <= 1) {
                        cfiScroll = ratio;
                      }
                    }
                  }
                }

                const fallback = fallbackFromLocation();
                startIndex = cfiChapter ?? fallback.chapter ?? startIndex;
                savedScrollRatio = cfiScroll ?? fallback.scroll ?? savedScrollRatio;
                savedBlockIndex = fallback.block;
                textOffset = decodeOffset(progress.currentLocation, startIndex);
              }
            } catch {
              // Silently ignore
            }
          }
        }

        // Seed the scroll map so continuous-flow mode restores the exact position.
        if (savedScrollRatio > 0) {
          rememberScrollPosition(startIndex, savedScrollRatio);
        }
        if (savedBlockIndex !== null) {
          blockPositionsRef.current.set(startIndex, savedBlockIndex);
        }

        setCurrentIndex(startIndex);
        currentIndexRef.current = startIndex;

        pendingPlace.current = {chapter:startIndex,ratio:savedScrollRatio,offset:textOffset};
        await loadChapterRef.current(startIndex, null, savedScrollRatio);
        setIsLoading(false);

        if (!skipRestore && (startIndex > 0 || savedScrollRatio > 0) && !hasShownResumeToastRef.current) {
          hasShownResumeToastRef.current = true;
          const pct = bookMetadata.total_chapters > 0
            ? Math.round((startIndex / bookMetadata.total_chapters) * 100)
            : 0;
          useToastStore.getState().addToast({
            id: 'resume-reading',
            title: 'Resuming reading',
            description: `Chapter ${startIndex + 1} of ${bookMetadata.total_chapters} (${pct}%)`,
            variant: 'info',
            duration: 3000,
          });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load eBook');
        setIsLoading(false);
      }
    };

    void run();
    const hideFlush = () => flushProgressNow();
    // Android can background/kill the app without unmounting React — flush the
    // debounced scroll save on hide so the last position survives.
    window.addEventListener('pagehide', hideFlush);
    document.addEventListener('visibilitychange', hideFlush);
    return () => {
      window.removeEventListener('pagehide', hideFlush);
      document.removeEventListener('visibilitychange', hideFlush);
      if (saveScrollProgressRef.current) {
        clearTimeout(saveScrollProgressRef.current);
        saveScrollProgressRef.current = null;
      }
      flushProgressNow();
      returnPlace.current = null;
      livePlace.current = null;
      pendingPlace.current = null;
      clearProcessedChapterCache(bookId);
      // Drop the per-chapter scroll-ratio map when the reader closes or the
      // book changes — indices from the previous book must not restore wrong
      // positions in the next one (the 100-entry cap stays intact).
      scrollPositionsRef.current = new Map<number, number>();
      blockPositionsRef.current = new Map<number, number>();
      api.closeBookRenderer(bookId).catch(logger.error);
    };
  }, [bookPath, bookId, flushProgressNow]);

  const handleClose = useCallback(() => {
    if (saveScrollProgressRef.current) {
      clearTimeout(saveScrollProgressRef.current);
      saveScrollProgressRef.current = null;
    }
    flushProgressNow();
    clearProcessedChapterCache(bookId);
    onClose();
  }, [bookId, flushProgressNow, onClose]);

  // ────────────────────────────────────────────────────────────
  // NAVIGATION
  // ────────────────────────────────────────────────────────────
  const nextChapter = useCallback(() => {
    if (!metadata) return;
    if (activePovCharacter && povChapterIndices.length > 0) {
      const nextIdx = getNextPovChapter(currentIndex, povChapterIndices);
      if (nextIdx !== null) {
        loadChapter(nextIdx, null, 0);
        return;
      }
    }
    if (currentIndex < metadata.total_chapters - 1) {
      loadChapter(currentIndex + 1, null, 0); // Start at beginning of next chapter
    }
  }, [metadata, currentIndex, loadChapter, activePovCharacter, povChapterIndices]);

  const prevChapter = useCallback((startAtEnd = false) => {
    if (activePovCharacter && povChapterIndices.length > 0) {
      const prevIdx = getPrevPovChapter(currentIndex, povChapterIndices);
      if (prevIdx !== null) {
        loadChapter(prevIdx, null, startAtEnd ? 1.0 : 0);
        return;
      }
    }
    if (currentIndex > 0) {
      loadChapter(currentIndex - 1, null, startAtEnd ? 1.0 : 0); // If paging backward, start at end of previous chapter
    }
  }, [currentIndex, loadChapter, activePovCharacter, povChapterIndices]);



  useEffect(() => {
    if (previousDoodleChapterRef.current === currentIndex) return;
    previousDoodleChapterRef.current = currentIndex;
    setActivePage(`epub-${bookId}-${currentIndex}`);
  }, [currentIndex, setActivePage, bookId]);

  // Preload adjacent chapters for page flip — deferred to idle time
  useEffect(() => {
    // Page-flip preloading duplicates processed HTML. Disable on Android;
    // navigation remains on-demand and memory stays bounded.
    if (isAndroid || !pageFlipEnabled || !metadata) {
      setNextChapterContent(null);
      setPrevChapterContent(null);
      return;
    }

    let cancelled = false;

    const preload = async () => {
      // Preload next chapter
      if (currentIndex < metadata.total_chapters - 1) {
        try {
          const processed = await loadProcessedChapter(bookId, currentIndex + 1);
          if (!cancelled) setNextChapterContent(processed.content);
        } catch {
          if (!cancelled) setNextChapterContent(null);
        }
      } else {
        if (!cancelled) setNextChapterContent(null);
      }

      // Preload prev chapter
      if (currentIndex > 0) {
        try {
          const processed = await loadProcessedChapter(bookId, currentIndex - 1);
          if (!cancelled) setPrevChapterContent(processed.content);
        } catch {
          if (!cancelled) setPrevChapterContent(null);
        }
      } else {
        if (!cancelled) setPrevChapterContent(null);
      }
    };

    // Use requestIdleCallback to avoid blocking the main thread
    const idleId = 'requestIdleCallback' in window
      ? (window as Window & { requestIdleCallback: (callback: () => void) => number }).requestIdleCallback(() => preload())
      : setTimeout(() => preload(), 500);

    return () => {
      cancelled = true;
      if ('cancelIdleCallback' in window) {
        (window as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(idleId);
      } else {
        clearTimeout(idleId);
      }
    };
  }, [currentIndex, pageFlipEnabled, metadata, bookId]);

  // ────────────────────────────────────────────────────────────
  // ANNOTATION HIGHLIGHTS — render saved highlights into DOM
  // ────────────────────────────────────────────────────────────
  const applyAnnotationsNow = useCallback(async () => {
    const container = contentContainerRef.current;
    if (!container || continuousFlow) return;

    try {
      const annotations = await api.getAnnotations(bookId);
      const chapterLocation = `chapter_${currentIndexRef.current}`;
      const chapterAnnotations = annotations.filter(
        (a) =>
          a.location === chapterLocation ||
          a.location.startsWith(`${chapterLocation}:`)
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
  }, [bookId, continuousFlow]);

  useEffect(() => {
    if (!currentChapter || isLoading) return;

    // Ensure dangerouslySetInnerHTML content is in the DOM
    const timerId = window.setTimeout(applyAnnotationsNow, 60);

    const handleAnnotationChanged = () => {
      window.setTimeout(applyAnnotationsNow, 50);
    };
    window.addEventListener('annotation-changed', handleAnnotationChanged);

    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('annotation-changed', handleAnnotationChanged);
    };
  }, [currentChapter, currentIndex, isLoading, applyAnnotationsNow]);

  // Dedicated reactive listener to jump directly to the exact line of any clicked
  // annotation. Flow: resolve the target chapter BEFORE scrolling — if it differs
  // from the loaded chapter, switch chapters first and let this effect re-run after
  // currentIndex changes (React commits → effects run), then apply highlights and
  // scroll in a single requestAnimationFrame (one layout pass, no busy retry loop).
  const pendingAnnotationId = useReaderUIStore((state) => state.pendingAnnotationId);
  useEffect(() => {
    if (!pendingAnnotationId) return;
    // Continuous mode renders ContinuousEpubView (and shares contentContainerRef) —
    // it owns pending-annotation scrolling there; acting here would double-run.
    if (continuousFlow) return;
    // Chapter (re)load in progress: the container still shows the old chapter.
    // Return without touching pending — the effect re-runs when isLoading flips.
    if (isLoading) return;

    let cancelled = false;
    let redirects = 0;

    const tryScroll = async () => {
      if (cancelled) return;
      const container = contentContainerRef.current;
      if (!container) return; // not rendered yet — effect re-runs via deps below

      // Resolve the annotation's chapter from its location BEFORE scrolling.
      let targetIndex: number | null = null;
      let chapterAnnotations: Annotation[] = [];
      try {
        const annotations = await api.getAnnotations(bookId);
        if (cancelled) return;
        const target = annotations.find((a) => a.id === pendingAnnotationId);
        const chapterMatch = target?.location?.match(/^chapter_(\d+)/);
        if (chapterMatch) targetIndex = parseInt(chapterMatch[1], 10);
        const chapterLocation = `chapter_${currentIndexRef.current}`;
        chapterAnnotations = annotations.filter(
          (a) =>
            a.location === chapterLocation ||
            a.location.startsWith(`${chapterLocation}:`)
        );
      } catch {
        // Non-critical — fall through and scroll anyway.
      }

      // Cross-chapter: load the target chapter FIRST, wait for the render, and
      // let the follow-up effect run (currentIndex dep) finish the scroll.
      if (targetIndex !== null && targetIndex !== currentIndexRef.current) {
        const inBounds =
          targetIndex >= 0 &&
          (!metadataRef.current || targetIndex < metadataRef.current.total_chapters);
        if (!inBounds) {
          useReaderUIStore.getState().setPendingAnnotationId(null);
          return;
        }
        await loadChapterRef.current(targetIndex);
        if (cancelled) return;
        if (currentIndexRef.current !== targetIndex && redirects < 3) {
          // Load was deferred (another chapter load in flight) or still settling:
          // bounded re-check, not a busy loop; give up after 3 redirects.
          redirects++;
          setTimeout(tryScroll, 120);
        } else if (currentIndexRef.current !== targetIndex) {
          useReaderUIStore.getState().setPendingAnnotationId(null);
        }
        return;
      }

      // Same chapter: apply highlights and scroll in ONE rAF (single layout
      // pass), then ONE rAF-delayed retry for highlights-DOM timing, then give
      // up and clear pending exactly once.
      requestAnimationFrame(() => {
        if (cancelled) return;
        const c = contentContainerRef.current;
        if (!c) return;
        applyHighlightsToDOM(c, chapterAnnotations);
        if (scrollToAnnotationMark(c, pendingAnnotationId)) {
          useReaderUIStore.getState().setPendingAnnotationId(null);
          return;
        }
        requestAnimationFrame(() => {
          if (cancelled) return;
          if (scrollToAnnotationMark(contentContainerRef.current, pendingAnnotationId)) {
            useReaderUIStore.getState().setPendingAnnotationId(null);
          } else {
            // Give up — mark never materialised.
            useReaderUIStore.getState().setPendingAnnotationId(null);
          }
        });
      });
    };

    const timerId = setTimeout(tryScroll, 40);
    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [pendingAnnotationId, currentIndex, isLoading, continuousFlow, bookId]);

  const isHorizontalPaging = twoPageView || isPaginated;
  const paper = usesPaper(readingSettings);
  const pageBehavior = !paper && animationStyle !== 'none' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'smooth' : 'instant';

  const lastPageNavigationRef = useRef(0);
  const lastTouchNavigationRef = useRef(0);

  const nextPage = useCallback(() => {
    const now = Date.now();
    if (now - lastPageNavigationRef.current < 120) return;
    lastPageNavigationRef.current = now;

    if (!isFocusMode && !isTopBarShortcutOnly) {
      setTopBarVisible(false);
    }

    // Normal scroll mode or paginated / two-page mode
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        const { scrollLeft, scrollWidth, clientWidth } = canvasRef.current;
        const maxScroll = scrollWidth - clientWidth;
        // If at or near the end of the chapter spreads, navigate to next chapter
        if (maxScroll <= 20 || scrollLeft >= maxScroll - 30) {
          nextChapter();
        } else {
          const target = Math.min(maxScroll, scrollLeft + clientWidth);
          liftPage(true);
          canvasRef.current.scrollTo({ 
            left: target, 
            behavior: pageBehavior
          });
        }
      } else if (!paper && pageFlipEnabled && pageFlipRef.current) {
        const flipped = pageFlipRef.current.flipForward();
        if (!flipped) {
          nextChapter();
        }
      } else {
        const { scrollTop, scrollHeight, clientHeight } = canvasRef.current;
        const maxScroll = scrollHeight - clientHeight;
        if (maxScroll <= 20 || scrollTop >= maxScroll - 50) {
          nextChapter();
        } else {
          liftPage(true);
          canvasRef.current.scrollBy({ 
            top: clientHeight * 0.85, 
            behavior: pageBehavior
          });
        }
      }
    } else {
      nextChapter();
    }
  }, [nextChapter, isHorizontalPaging, pageFlipEnabled, pageBehavior, paper, liftPage, isFocusMode, isTopBarShortcutOnly]);

  const prevPage = useCallback(() => {
    const now = Date.now();
    if (now - lastPageNavigationRef.current < 120) return;
    lastPageNavigationRef.current = now;

    if (!isFocusMode && !isTopBarShortcutOnly) {
      setTopBarVisible(false);
    }

    // Normal scroll mode or paginated / two-page mode
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        const { scrollLeft, clientWidth } = canvasRef.current;
        if (scrollLeft <= 30) {
          prevChapter(true);
        } else {
          const target = Math.max(0, scrollLeft - clientWidth);
          liftPage(false);
          canvasRef.current.scrollTo({ 
            left: target, 
            behavior: pageBehavior
          });
        }
      } else if (!paper && pageFlipEnabled && pageFlipRef.current) {
        const flipped = pageFlipRef.current.flipBackward();
        if (!flipped) {
          prevChapter(true);
        }
      } else {
        const { scrollTop, clientHeight } = canvasRef.current;
        if (scrollTop <= 50) {
          prevChapter(true);
        } else {
          liftPage(false);
          canvasRef.current.scrollBy({ 
            top: -clientHeight * 0.85, 
            behavior: pageBehavior
          });
        }
      }
    } else {
      prevChapter(true);
    }
  }, [prevChapter, isHorizontalPaging, pageFlipEnabled, pageBehavior, paper, liftPage, isFocusMode, isTopBarShortcutOnly]);

  // Mouse wheel navigation, Ctrl+Wheel zoom, trackpad flip & Scroll Up/Down topbar visibility
  const lastWheelTimeRef = useRef(0);
  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    // Ctrl/Cmd + Mouse Wheel: dynamic font scaling with 80ms throttle
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheelTimeRef.current > 80) {
        lastWheelTimeRef.current = now;
        if (e.deltaY < 0) {
          useReadingSettings.getState().increaseFontSize();
        } else if (e.deltaY > 0) {
          useReadingSettings.getState().decreaseFontSize();
        }
      }
      return;
    }

    // Detect vertical scroll direction to show/hide top bar
    if (e.deltaY < -10) {
      // Scroll Up -> Show top bar!
      setTopBarVisible(true);
    } else if (e.deltaY > 20) {
      // Scroll Down -> Hide top bar
      if (!isFocusMode && !isTopBarShortcutOnly) {
        setTopBarVisible(false);
      }
    }

    // If a modal, translation, define, or selection popup is active, disable wheel page navigation
    if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(e.target as Element)) {
      return;
    }

    // Page navigation via wheel / trackpad
    // In horizontal paging: wheel deltaY or deltaX turns pages
    // In page-flip mode: trackpad horizontal swipe (deltaX) turns pages
    const canWheelPage = isHorizontalPaging || (pageFlipEnabled && Math.abs(e.deltaX) > Math.abs(e.deltaY));
    if (!canWheelPage) {
      return;
    }

    const delta = isHorizontalPaging
      ? (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX)
      : e.deltaX;

    if (Math.abs(delta) > 20) {
      const now = Date.now();
      if (now - lastWheelTimeRef.current > 250) {
        lastWheelTimeRef.current = now;
        if (delta > 0) {
          nextPage();
        } else {
          prevPage();
        }
      }
    }
  }, [isHorizontalPaging, pageFlipEnabled, nextPage, prevPage, isFocusMode, isTopBarShortcutOnly, setTopBarVisible]);

  // Click zone handling in simple mode: left 25% prev chapter, right 25% next chapter, center 50% toggle top bar
  const handleCanvasClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (Date.now() - lastTouchNavigationRef.current < 500) return;
    
    // If a popup (Translate, Define, Note, Dialog) or text selection is active, disable page navigation!
    if (isSelectionOrNoteActive()) {
      return;
    }

    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      return;
    }
    const target = e.target as HTMLElement;
    if (isTouchOnSelectionOrModal(target) || target.closest('button, a, input, select, textarea, [role="button"], .premium-nav-arrow, mark.epub-highlight, mark.pdf-highlight, [data-note-content], [data-annotation-id], .reader-annotation-tooltip, .translation-popup, .text-selection-toolbar')) {
      return;
    }

    const clickX = e.clientX || (e.nativeEvent as any)?.clientX || (e.nativeEvent as any)?.changedTouches?.[0]?.clientX || 0;
    const width = window.innerWidth;
    const clickRatio = width > 0 ? clickX / width : 0.5;

    // Edge taps turn PAGES in explicit horizontal-paging mode or page-flip mode
    const canPageTurn = isHorizontalPaging || pageFlipEnabled;
    if (canPageTurn && clickRatio < 0.25) {
      lastTouchNavigationRef.current = Date.now();
      triggerHaptic(10);
      prevPage();
      return;
    }
    if (canPageTurn && clickRatio > 0.75) {
      lastTouchNavigationRef.current = Date.now();
      triggerHaptic(10);
      nextPage();
      return;
    }

    // Any non-paging tap toggles the top bar
    if (!isFocusMode && !isTopBarShortcutOnly) {
      setTopBarVisible(!useReaderUIStore.getState().isTopBarVisible);
    }
  }, [prevPage, nextPage, isHorizontalPaging, pageFlipEnabled, isFocusMode, isTopBarShortcutOnly, setTopBarVisible]);

  const scrollLineUp = useCallback(() => {
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        prevPage();
      } else {
        canvasRef.current.scrollBy({ top: -140, behavior: 'smooth' });
      }
    }
  }, [isHorizontalPaging, prevPage]);

  const scrollLineDown = useCallback(() => {
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        nextPage();
      } else {
        canvasRef.current.scrollBy({ top: 140, behavior: 'smooth' });
      }
    }
  }, [isHorizontalPaging, nextPage]);

  const scrollToTop = useCallback(() => {
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        canvasRef.current.scrollTo({ left: 0, behavior: 'smooth' });
      } else {
        canvasRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }, [isHorizontalPaging]);

  const scrollToBottom = useCallback(() => {
    if (canvasRef.current) {
      if (isHorizontalPaging) {
        canvasRef.current.scrollTo({ left: canvasRef.current.scrollWidth, behavior: 'smooth' });
      } else {
        canvasRef.current.scrollTo({ top: canvasRef.current.scrollHeight, behavior: 'smooth' });
      }
    }
  }, [isHorizontalPaging]);

  const handleToggleBookmark = useCallback(async () => {
    try {
      const chapterLoc = `chapter_${currentIndexRef.current}`;
      const annotations = await api.getAnnotations(bookId);
      const existing = annotations.find(
        (a) => a.annotationType === 'bookmark' && a.location === chapterLoc
      );
      if (existing?.id) {
        await api.deleteAnnotation(existing.id);
        setIsCurrentChapterBookmarked(false);
        notifyAnnotationsChanged();
        useToastStore.getState().addToast({
          title: 'Bookmark removed',
          variant: 'info',
        });
      } else {
        const currentChapterTitle =
          toc[currentIndexRef.current]?.label ||
          (metadata ? `Chapter ${currentIndexRef.current + 1} of ${metadata.total_chapters}` : `Chapter ${currentIndexRef.current + 1}`);
        await api.createAnnotation(
          bookId,
          'bookmark',
          chapterLoc,
          undefined,
          undefined,
          undefined,
          '#e11d48',
          undefined,
          currentChapterTitle
        );
        setIsCurrentChapterBookmarked(true);
        notifyAnnotationsChanged();
        useToastStore.getState().addToast({
          title: 'Bookmark added',
          variant: 'success',
        });
      }
    } catch (err) {
      logger.error('Failed to toggle bookmark:', err);
    }
  }, [bookId, metadata, toc]);

  // Keyboard shortcuts
  usePremiumReaderKeyboard({
    onPrevChapter: () => prevChapter(true),
    onNextChapter: () => nextChapter(),
    onPrevPage: prevPage,
    onNextPage: nextPage,
    onScrollUp: scrollLineUp,
    onScrollDown: scrollLineDown,
    onScrollTop: scrollToTop,
    onScrollBottom: scrollToBottom,
    onToggleFullscreen: toggleFullscreen,
    onToggleBookmark: handleToggleBookmark,
    onToggleMapHUD: () => {
      if (isAndroid) return;
      setIsMapHUDOpen(prev => {
        const next = !prev;
        if (next) setTopBarVisible(false);
        return next;
      });
    },
    onToggleVocabModal: () => {
      if (isAndroid) return;
      setIsVocabModalOpen(prev => {
        const next = !prev;
        if (next) setTopBarVisible(false);
        return next;
      });
    },
    onOpenQuickFind: () => setQuickFindOpen(true),
    onToggleSettings: () => setQuickSettingsOpen(!useReaderUIStore.getState().isQuickSettingsOpen),
    isPaginatedOrTwoPage: isHorizontalPaging,
    pageFlipEnabled: pageFlipEnabled && !isHorizontalPaging,
  });

  // Quick Find DOM highlighting & cleanup
  const clearQuickFindMarks = useCallback(() => {
    const marks = quickFindMarksRef.current;
    if (marks.length === 0) return;
    const parents = new Set<Node>();
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (parent) {
        parents.add(parent);
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      }
    }
    for (const parent of parents) {
      if (parent instanceof Element) {
        parent.normalize();
      }
    }
    quickFindMarksRef.current = [];
  }, []);

  const applyQuickFindActiveStyle = useCallback((marks: HTMLElement[], activeIdx: number) => {
    marks.forEach((mark, i) => {
      if (i === activeIdx) {
        mark.setAttribute('data-quick-find-active', 'true');
        mark.style.backgroundColor = '#f59e0b';
        mark.style.color = '#111827';
        mark.style.outline = '2px solid #d97706';
      } else {
        mark.removeAttribute('data-quick-find-active');
        mark.style.backgroundColor = 'rgba(251, 191, 36, 0.45)';
        mark.style.color = 'inherit';
        mark.style.outline = 'none';
      }
    });
  }, []);

  const goToQuickFindMatch = useCallback((nextIdx: number) => {
    const marks = quickFindMarksRef.current;
    if (marks.length === 0) return;
    const wrapped = ((nextIdx % marks.length) + marks.length) % marks.length;
    applyQuickFindActiveStyle(marks, wrapped);
    marks[wrapped]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setQuickFindActiveIndex(wrapped);
  }, [applyQuickFindActiveStyle]);

  useEffect(() => {
    if (isQuickFindOpen && !isAndroid) {
      requestAnimationFrame(() => {
        quickFindInputRef.current?.focus();
        quickFindInputRef.current?.select();
      });
    }
  }, [isQuickFindOpen]);

  useEffect(() => {
    clearQuickFindMarks();
    const query = quickFindQuery.trim();
    const root = contentContainerRef.current;
    if (!isQuickFindOpen || isAndroid || !query || !root) {
      setQuickFindMatchCount(0);
      setQuickFindActiveIndex(0);
      return;
    }

    const lowerQuery = query.toLowerCase();
    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || parent.closest('[data-quick-find="true"], .premium-quick-find')) {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue && node.nodeValue.toLowerCase().includes(lowerQuery)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      },
    });

    let current: Node | null;
    while ((current = walker.nextNode())) {
      textNodes.push(current as Text);
    }

    const createdMarks: HTMLElement[] = [];
    const MAX_MATCHES = 500;

    for (const textNode of textNodes) {
      if (createdMarks.length >= MAX_MATCHES) break;
      const text = textNode.nodeValue || '';
      const lowerText = text.toLowerCase();
      let cursor = 0;
      const frag = document.createDocumentFragment();
      let hasMatch = false;

      while (cursor < text.length && createdMarks.length < MAX_MATCHES) {
        const matchIdx = lowerText.indexOf(lowerQuery, cursor);
        if (matchIdx === -1) break;
        hasMatch = true;
        if (matchIdx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, matchIdx)));
        }
        const mark = document.createElement('mark');
        mark.setAttribute('data-quick-find', 'true');
        mark.style.borderRadius = '2px';
        mark.style.padding = '0 1px';
        mark.textContent = text.slice(matchIdx, matchIdx + query.length);
        frag.appendChild(mark);
        createdMarks.push(mark);
        cursor = matchIdx + query.length;
      }

      if (hasMatch) {
        if (cursor < text.length) {
          frag.appendChild(document.createTextNode(text.slice(cursor)));
        }
        textNode.parentNode?.replaceChild(frag, textNode);
      }
    }

    quickFindMarksRef.current = createdMarks;
    setQuickFindMatchCount(createdMarks.length);
    setQuickFindActiveIndex(0);
    if (createdMarks.length > 0) {
      applyQuickFindActiveStyle(createdMarks, 0);
      beginPreview();
      createdMarks[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    return () => {
      clearQuickFindMarks();
    };
  }, [isQuickFindOpen, quickFindQuery, currentIndex, clearQuickFindMarks, applyQuickFindActiveStyle, beginPreview]);

  // Handle page flip completion — navigate to next/prev chapter
  const handleFlipComplete = useCallback((direction: 'forward' | 'backward') => {
    if (direction === 'forward') {
      nextChapter();
    } else {
      prevChapter();
    }
  }, [nextChapter, prevChapter]);

  // Current page identifier for doodle storage
  const currentPageId = useMemo(() => `chapter_${currentIndex}`, [currentIndex]);

  // ────────────────────────────────────────────────────────────
  // TOUCH GESTURES (SWIPE, DOUBLE-TAP & SINGLE TAP)
  // ────────────────────────────────────────────────────────────
  const touchStartRef = useRef<{ x: number, y: number, time: number } | null>(null);
  const lastTapTimeRef = useRef<number>(0);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    const target = e.target as Element;
    if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(target)) {
      touchStartRef.current = null;
      brightnessDragRef.current = null;
      return;
    }
    if (e.touches.length !== 1) return;
    if (isAndroid && e.touches[0].clientX <= 28) {
      touchStartRef.current = null;
      brightnessDragRef.current = {
        startY: e.touches[0].clientY,
        startBrightness: useReadingSettings.getState().brightness ?? 1,
        active: false,
      };
      return;
    }
    brightnessDragRef.current = null;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now()
    };
  }, []);

  const handleBrightnessTouchMove = useCallback((e: React.TouchEvent) => {
    if (!isAndroid || !brightnessDragRef.current || e.touches.length !== 1) return;
    const dy = brightnessDragRef.current.startY - e.touches[0].clientY;
    if (!brightnessDragRef.current.active && Math.abs(dy) < 6) return;
    brightnessDragRef.current.active = true;
    const nextBrightness = Math.min(
      1.5,
      Math.max(0.4, Number((brightnessDragRef.current.startBrightness + dy / 220).toFixed(2)))
    );
    useReadingSettings.getState().setBrightness(nextBrightness);
    setBrightnessHudValue(nextBrightness);
  }, []);

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (brightnessDragRef.current) {
      const wasActive = brightnessDragRef.current.active;
      brightnessDragRef.current = null;
      setBrightnessHudValue(null);
      if (wasActive) {
        touchStartRef.current = null;
        return;
      }
    }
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
        // Scrolled UP -> Show top bar
        setTopBarVisible(true);
      } else if (dy < -35) {
        // Scrolled DOWN -> Hide top bar
        if (!isFocusMode && !isTopBarShortcutOnly) {
          setTopBarVisible(false);
        }
      }
    }

    // Fast horizontal swipe (< 450ms, |dx| > 35)
    if (dt < 450 && Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      lastTouchNavigationRef.current = Date.now();
      triggerHaptic(12);
      if (dx < 0) {
        nextPage();
      } else {
        prevPage();
      }
      return;
    }

    // Double Tap detection (< 300ms apart) -> Toggle top bar
    const now = Date.now();
    const timeSinceLastTap = now - lastTapTimeRef.current;
    lastTapTimeRef.current = now;

    if (dt < 300 && Math.abs(dx) < 20 && Math.abs(dy) < 20 && timeSinceLastTap < 320 && timeSinceLastTap > 30) {
      lastTouchNavigationRef.current = now;
      triggerHaptic(15);
      const uiStore = useReaderUIStore.getState();
      if (uiStore.isSidebarOpen) {
        uiStore.closeSidebar();
      } else {
        setTopBarVisible(!uiStore.isTopBarVisible);
      }
      return;
    }

    // Single Tap (< 350ms, |dx| < 20, |dy| < 20): edge taps turn PAGES in
    // explicit horizontal-paging mode or page-flip mode — in vertical scroll mode
    // they don't jump, so any tap toggles the top bar.
    if (dt < 350 && Math.abs(dx) < 20 && Math.abs(dy) < 20) {
      const windowWidth = window.innerWidth;
      const tapX = touchEnd.clientX;
      const tapRatio = windowWidth > 0 ? tapX / windowWidth : 0.5;

      const canPageTurn = isHorizontalPaging || pageFlipEnabled;
      if (canPageTurn && tapRatio < 0.25) {
        lastTouchNavigationRef.current = Date.now();
        triggerHaptic(10);
        prevPage();
      } else if (canPageTurn && tapRatio > 0.75) {
        lastTouchNavigationRef.current = Date.now();
        triggerHaptic(10);
        nextPage();
      } else {
        // Toggle top bar
        triggerHaptic(8);
        const uiStore = useReaderUIStore.getState();
        if (uiStore.isSidebarOpen) {
          uiStore.closeSidebar();
        } else {
          setTopBarVisible(!uiStore.isTopBarVisible);
        }
      }
    }
  }, [isDoodleMode, nextPage, prevPage, isHorizontalPaging, pageFlipEnabled, isFocusMode, isTopBarShortcutOnly, setTopBarVisible]);

  // ────────────────────────────────────────────────────────────
  // RENDER
  // ────────────────────────────────────────────────────────────

  // ────────────────────────────────────────────────────────────
  // HOLD-TO-AUTO-SCROLL (Android) — press and hold the reading
  // surface to auto-scroll; release to stop. Native long-press text
  // selection cancels it (checked per frame), and the existing
  // tap / double-tap / swipe logic is untouched.
  // ────────────────────────────────────────────────────────────
  const HOLD_AUTO_SCROLL_MS = 550;
  const HOLD_MOVE_TOLERANCE_PX = 14;
  // Hold-to-auto-scroll speed curve: starts fast and accelerates while held.
  const HOLD_AUTO_SCROLL_START_PX_PER_S = 150;
  const HOLD_AUTO_SCROLL_RAMP_PX_PER_S2 = 15; // +15 px/s per second held
  const HOLD_AUTO_SCROLL_MAX_PX_PER_S = 300;
  // Paginated advance interval: 1600ms initially, accelerating to 900ms over 10s held.
  const PAGINATED_AUTO_ADVANCE_START_MS = 1600;
  const PAGINATED_AUTO_ADVANCE_MIN_MS = 900;

  const nextPageRef = useRef<() => void>(() => { });
  useEffect(() => { nextPageRef.current = nextPage; }, [nextPage]);

  const holdStateRef = useRef<{
    timer: number | null;
    raf: number | null;
    lastTs: number;
    startTs: number;
    pageAccMs: number;
    pointer: { x: number; y: number } | null;
  }>({ timer: null, raf: null, lastTs: 0, startTs: 0, pageAccMs: 0, pointer: null });
  const autoScrollActiveRef = useRef(false);

  const stopAutoScroll = useCallback(() => {
    const h = holdStateRef.current;
    if (h.timer != null) { clearTimeout(h.timer); h.timer = null; }
    if (h.raf != null) { cancelAnimationFrame(h.raf); h.raf = null; }
    h.pointer = null;
    if (autoScrollActiveRef.current) {
      autoScrollActiveRef.current = false;
      triggerHaptic(10);
    }
  }, []);

  const beginAutoScroll = useCallback(() => {
    if (autoScrollActiveRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    autoScrollActiveRef.current = true;
    triggerHaptic(14);

    const isPaginatedCanvas =
      canvas.classList.contains('premium-reading-canvas--paginated') ||
      canvas.classList.contains('premium-reading-canvas--two-page');

    const h = holdStateRef.current;
    h.lastTs = performance.now();
    h.startTs = h.lastTs;
    h.pageAccMs = 0;

    // Match the previous on-hold feel: the first paginated advance is immediate;
    // afterwards the single rAF loop below re-advances via an accumulator.
    if (isPaginatedCanvas) {
      nextPageRef.current();
    }

    const step = (ts: number) => {
      const hs = holdStateRef.current;
      if (!autoScrollActiveRef.current || hs.raf == null) return;
      const dt = Math.min(ts - hs.lastTs, 100);
      hs.lastTs = ts;
      // The OS long-press text selection cancels the scroll.
      const selection = window.getSelection();
      if (selection && selection.toString().length > 0) {
        stopAutoScroll();
        return;
      }
      const canvasEl = canvasRef.current;
      if (!canvasEl) {
        stopAutoScroll();
        return;
      }

      const heldSeconds = (ts - hs.startTs) / 1000;

      if (isPaginatedCanvas) {
        // Accelerating page-advance interval: 1600ms → 900ms over 10s held.
        hs.pageAccMs += dt;
        const interval = Math.max(
          PAGINATED_AUTO_ADVANCE_MIN_MS,
          PAGINATED_AUTO_ADVANCE_START_MS -
            (PAGINATED_AUTO_ADVANCE_START_MS - PAGINATED_AUTO_ADVANCE_MIN_MS) *
              Math.min(heldSeconds / 10, 1),
        );
        if (hs.pageAccMs >= interval) {
          hs.pageAccMs = 0;
          nextPageRef.current();
        }
      } else {
        // Accelerating continuous scroll: 150 px/s, +15 px/s per second held, cap 300 px/s.
        const speed = Math.min(
          HOLD_AUTO_SCROLL_START_PX_PER_S + HOLD_AUTO_SCROLL_RAMP_PX_PER_S2 * heldSeconds,
          HOLD_AUTO_SCROLL_MAX_PX_PER_S,
        );
        canvasEl.scrollTop += (speed * dt) / 1000;
        const maxScroll = canvasEl.scrollHeight - canvasEl.clientHeight;
        if (maxScroll <= 0 || canvasEl.scrollTop >= maxScroll - 2) {
          stopAutoScroll();
          return;
        }
      }
      hs.raf = requestAnimationFrame(step);
    };
    h.raf = requestAnimationFrame(step);
  }, [stopAutoScroll]);

  const handleHoldTouchStart = useCallback((e: React.TouchEvent) => {
    if (!isAndroid || isDoodleMode) return;
    if (isSelectionOrNoteActive() || isTouchOnSelectionOrModal(e.target as Element)) return;
    if (e.touches.length !== 1) return;
    stopAutoScroll();
    const t = e.touches[0];
    const h = holdStateRef.current;
    h.pointer = { x: t.clientX, y: t.clientY };
    h.timer = window.setTimeout(() => {
      h.timer = null;
      beginAutoScroll();
    }, HOLD_AUTO_SCROLL_MS);
  }, [beginAutoScroll, stopAutoScroll, isDoodleMode]);

  const handleHoldTouchMove = useCallback((e: React.TouchEvent) => {
    const h = holdStateRef.current;
    if (h.timer == null || !h.pointer) return;
    if (autoScrollActiveRef.current) return; // already scrolling — ignore drift
    if (e.touches.length !== 1) {
      stopAutoScroll();
      return;
    }
    const t = e.touches[0];
    const dx = t.clientX - h.pointer.x;
    const dy = t.clientY - h.pointer.y;
    if (Math.sqrt(dx * dx + dy * dy) > HOLD_MOVE_TOLERANCE_PX) {
      if (h.timer != null) { clearTimeout(h.timer); h.timer = null; }
      h.pointer = null;
    }
  }, [stopAutoScroll]);

  const handleHoldTouchEnd = useCallback((_e: React.TouchEvent) => { stopAutoScroll(); }, [stopAutoScroll]);
  const handleHoldTouchCancel = useCallback((_e: React.TouchEvent) => { stopAutoScroll(); }, [stopAutoScroll]);

  useEffect(() => () => stopAutoScroll(), [stopAutoScroll]);

  const handleContainerDoubleClick = useCallback((e: React.MouseEvent) => {
    if (isDoodleMode || isSelectionOrNoteActive()) return;
    
    const target = e.target as Element;
    if (e.defaultPrevented || !target || typeof target.closest !== 'function') return;
    
    if (
      isTouchOnSelectionOrModal(target) ||
      target.closest('a') ||
      target.closest('button') ||
      target.closest('.premium-top-bar') ||
      target.closest('.premium-sidebar') ||
      target.closest('.text-selection-toolbar') ||
      target.closest('.character-network-graph') ||
      target.closest('[data-graph-fullscreen]') ||
      target.closest('.fixed.inset-0')
    ) {
      return;
    }

    triggerHaptic(15);
    const uiStore = useReaderUIStore.getState();
    if (uiStore.isSidebarOpen) {
      uiStore.closeSidebar();
    } else {
      setTopBarVisible(!uiStore.isTopBarVisible);
    }
  }, [isDoodleMode, setTopBarVisible]);

  const handleContainerClick = useCallback((e: React.MouseEvent) => {
    if (isDoodleMode || isSelectionOrNoteActive()) return;
    const target = e.target as Element;
    if (e.defaultPrevented || !target || typeof target.closest !== 'function') return;

    // Check for footnote link clicks
    const anchor = target.closest('a');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      const epubType = anchor.getAttribute('epub:type') || '';
      const role = anchor.getAttribute('role') || '';
      const isFootnote =
        href.includes('#') ||
        epubType.includes('noteref') ||
        role.includes('doc-noteref');

      if (isFootnote && href.includes('#')) {
        const targetId = href.split('#')[1];
        if (targetId) {
          const targetEl = contentContainerRef.current?.querySelector(`#${CSS.escape(targetId)}`);
          if (targetEl) {
            e.preventDefault();
            e.stopPropagation();
            setActiveFootnote({
              title: anchor.textContent?.trim() || 'Footnote',
              content: sanitizeChapterHtml(targetEl.innerHTML),
              anchorRect: anchor.getBoundingClientRect(),
              targetId,
            });
            return;
          }
        }
      }
      return;
    }

    if (isTouchOnSelectionOrModal(target) || target.closest('button') || target.closest('.premium-top-bar') || target.closest('.premium-sidebar') || target.closest('.text-selection-toolbar') || target.closest('.doodle-toolbar')) {
      return;
    }

    if (Date.now() - lastTouchNavigationRef.current < 400) return;
    if (window.getSelection()?.toString().trim()) return;

    // Single tap on canvas toggles top bar / sidebar UI cleanly without accidental page jumps
    triggerHaptic(10);
    const uiStore = useReaderUIStore.getState();
    if (uiStore.isSidebarOpen) {
      uiStore.closeSidebar();
    } else {
      setTopBarVisible(!uiStore.isTopBarVisible);
    }
  }, [isDoodleMode, setTopBarVisible]);

  // Context menu state & handlers for right-click in reader
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number; selectedText?: string } | null>(null);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    // Desktop only — Android uses the mobile TextSelectionToolbar
    if (isAndroid || isDoodleMode) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, .premium-sidebar, .annotation-tooltip, .text-selection-toolbar, .doodle-toolbar')) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    const selection = window.getSelection()?.toString().trim();
    setContextMenuPos({
      x: e.clientX,
      y: e.clientY,
      selectedText: selection || undefined,
    });
  }, [isDoodleMode]);

  const handleCopySelection = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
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
  }, []);

  // ────────────────────────────────────────────────────────────
  // RENDER COMPUTATIONS (Hooks must be called before early returns)
  // ────────────────────────────────────────────────────────────

  const progressPercentage = metadata
    ? ((currentIndex + chapterProgressFraction) / Math.max(1,metadata.total_chapters)) * 100
    : 0;

  // Use the TOC to resolve readable chapter names instead of the renderer's manifest ID.
  const chapterSubtitle =
    findCurrentTocEntry(toc, currentIndex)?.label?.trim() ||
    (metadata ? `Chapter ${currentIndex + 1} of ${metadata.total_chapters}` : currentChapter?.title || '');

  const detectedEra = useMemo(() => {
    return detectEraFromTitle(chapterSubtitle);
  }, [chapterSubtitle]);

  const chapterMarginNotes = useMemo(() => {
    const chapterLoc = `chapter_${currentIndex}`;
    return currentAnnotations.filter(
      (a) =>
        (a.location === chapterLoc || a.location.startsWith(`${chapterLoc}:`)) &&
        ((a.noteContent && a.noteContent.trim().length > 0) || a.annotationType === 'note')
    );
  }, [currentAnnotations, currentIndex]);

  // ────────────────────────────────────────────────────────────
  // RENDER
  // ────────────────────────────────────────────────────────────

  if (error) {
    return (
      <div ref={setReaderContainerNode} className="premium-reader premium-reader--error">
        <div className="premium-error-container">
          <AlertCircle className="premium-error-icon" />
          <p className="premium-error-title">{error}</p>
          <p className="premium-error-subtitle">Try opening a different book or check the file format.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="premium-error-button"
          >
            Reload Page
          </button>
        </div>
      </div>
    );
  }

  if (!currentChapter) {
    return null;
  }

  return (
    <div 
      ref={setReaderContainerNode} 
      data-controls-visible={isTopBarVisible}
      className={`premium-reader ${isFocusMode ? 'premium-reader--focus-mode' : ''} ${cursorHidden ? 'premium-reader--cursor-hidden' : ''}`} 
      onClick={handleContainerClick} 
      onDoubleClick={handleContainerDoubleClick}
      onContextMenu={handleContextMenu}
      onTouchStart={(e) => {
        handleTouchStart(e);
        if (!(isAndroid && e.touches.length === 1 && e.touches[0].clientX <= 28)) {
          handleHoldTouchStart(e);
        }
      }}
      onTouchEnd={(e) => { handleTouchEnd(e); handleHoldTouchEnd(e); }}
      onTouchMove={(e) => { handleBrightnessTouchMove(e); handleHoldTouchMove(e); }}
      onTouchCancel={(e) => {
        brightnessDragRef.current = null;
        setBrightnessHudValue(null);
        handleHoldTouchCancel(e);
      }}
    >
      {/* Desktop Canvas & Border Innovations */}
      {!isAndroid && focusVignette && <ReaderFocusVignette />}
      {!isAndroid && collectorFrame !== 'none' && <ReaderFolioFrame style={collectorFrame} />}
      {!isAndroid && deckledEdgesEnabled && (
        <ReaderBorderDeckle
          currentIndex={currentIndex}
          totalChapters={metadata?.total_chapters || toc.length || 1}
          onNavigateToChapter={(idx) => void loadChapter(idx)}
        />
      )}
      {!isAndroid && rhythmBeads && (
        <ReaderMarginRhythmBeads
          currentIndex={currentIndex}
          totalChapters={metadata?.total_chapters || toc.length || 1}
          chapters={toc.map((t, idx) => ({ index: idx, title: t.label || `Chapter ${idx + 1}` }))}
          onNavigateToChapter={(idx) => void loadChapter(idx)}
        />
      )}

      {/* Corner Bookmark Ribbon */}
      <AnimatePresence>
        {isCurrentChapterBookmarked && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.2 }}
            className="absolute top-0 right-10 sm:right-14 z-20 pointer-events-none drop-shadow-md select-none"
            aria-hidden="true"
          >
            <div
              className="w-6 h-9 sm:w-7 sm:h-10 flex items-center justify-center pt-1 transition-colors duration-200"
              style={{
                backgroundColor: 'var(--bookmark-color, #e11d48)',
                clipPath: 'polygon(0 0, 100% 0, 100% 100%, 50% 80%, 0 100%)',
                filter: 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.22))',
              }}
            >
              <Bookmark size={13} className="text-white" fill="white" />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Auto-hide Top Bar — hover keeps it pinned, leaving re-arms the 2s timer */}
      <div
        onPointerEnter={() => setIsPointerOverTopBar(true)}
        onPointerLeave={() => setIsPointerOverTopBar(false)}
      >
        <ReaderTopBar
        bookId={bookId}
        title={metadata?.title || readerContent?.title || 'Loading...'}
        subtitle={chapterSubtitle}
        progress={progressPercentage}
        format="epub"
        onClose={handleClose}
        currentChapterIndex={currentIndex}
        bookAuthor={metadata?.author || undefined}
        coverUrl={metadata?.cover_path ? convertFileSrc(metadata.cover_path.replace(/\\/g, '/')) : undefined}
        onNavigateToChapter={(idx) => explore(idx)}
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
                {isAndroid ? (
                  <List className="premium-control-icon" />
                ) : (
                  <BookOpen className="premium-control-icon" />
                )}
              </button>
            </ReaderTooltip>

            <ReaderTooltip content={isCurrentChapterBookmarked ? "Remove bookmark" : "Bookmark this chapter"}>
              <button
                type="button"
                onClick={handleToggleBookmark}
                className={`premium-control-button ${isCurrentChapterBookmarked ? 'premium-control-button--active' : ''}`}
                style={isCurrentChapterBookmarked ? { color: 'var(--bookmark-color, #e11d48)' } : undefined}
                aria-label={isCurrentChapterBookmarked ? "Remove bookmark" : "Bookmark chapter"}
              >
                <Bookmark
                  className="premium-control-icon"
                  fill={isCurrentChapterBookmarked ? "currentColor" : "none"}
                />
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
              <svg aria-hidden="true" className="premium-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </button>

            {!isAndroid && (
              <ReaderTooltip content="Book Map & Cartography HUD (M)">
                <button
                  type="button"
                  onClick={() => {
                    setIsMapHUDOpen(true);
                    setTopBarVisible(false);
                  }}
                  className={`premium-control-button ${isMapHUDOpen ? 'premium-control-button--active' : ''}`}
                  aria-label="Book Map & Cartography HUD"
                >
                  <Compass className="premium-control-icon" />
                </button>
              </ReaderTooltip>
            )}

            {!isAndroid && (
              <ReaderTooltip content="Vocabulary Spaced Repetition (V)">
                <button
                  type="button"
                  onClick={() => {
                    setIsVocabModalOpen(true);
                    setTopBarVisible(false);
                  }}
                  className={`premium-control-button ${isVocabModalOpen ? 'premium-control-button--active' : ''}`}
                  aria-label="Vocabulary Review Deck"
                >
                  <Brain className="premium-control-icon" />
                </button>
              </ReaderTooltip>
            )}
          </>
        }
        />
      </div>

      {/* Reading Canvas */}
      {continuousFlow && metadata ? (
        <ContinuousEpubView
          bookId={bookId}
          metadata={metadata}
          initialChapterIndex={currentIndex}
          initialScrollRatio={scrollPositionsRef.current.get(currentIndex)}
          targetSnippet={flowSnippet}
          initialPlace={continuousTarget ?? livePlace.current}
          onChapterChange={(idx) => {
            setCurrentIndex(idx);
            const content = canvasRef.current?.querySelector(`[data-chapter-index="${idx}"] .premium-chapter-content`);
            setFlowWords(countWordsFromHtml(content?.innerHTML));
            // Update the ref immediately and save with the real scroll position instead of a hardcoded
            currentIndexRef.current = idx;
            flushProgressNow();
          }}
          widthClass={width}
          isFocusMode={isFocusMode}
          searchTerm={searchHighlight}
          navigationKey={continuousNavKey}
          scrollRef={canvasRef}
          contentRef={contentContainerRef}
          onScroll={handleScroll as any}
          onToggleUI={() => {
            // No-arg toggle: ContinuousEpubView calls onToggleUI() with no event,
            // so it must NOT be handleContainerClick (which reads e.target and
            // would throw on undefined, leaving the top bar stuck hidden).
            const ui = useReaderUIStore.getState();
            if (ui.isSidebarOpen) {
              ui.closeSidebar();
            } else {
              setTopBarVisible(!ui.isTopBarVisible);
            }
          }}
        />
      ) : (
        <div
          ref={canvasRef}
          onScroll={handleScroll as any}
          onWheel={handleWheel}
          onClick={handleCanvasClick}
          className={`premium-reading-canvas ${isFocusMode ? 'premium-reading-canvas--focus-mode' : ''} ${!isAndroid && isSidebarOpen && isSidebarDocked ? 'premium-reading-canvas--sidebar-docked' : ''} ${twoPageView ? 'premium-reading-canvas--two-page' : isPaginated ? 'premium-reading-canvas--paginated' : ''} ${isLoading ? 'opacity-50 pointer-events-none transition-opacity duration-300' : 'opacity-100 transition-opacity duration-300'}`}
        >
          <div className="marginalia-wrapper justify-center">
            <div
              ref={contentContainerRef}
              onClick={(e) => {
              // External links (http/https/mailto) → system browser; internal
              // links (anchors, epubcfi, relative) bubble on untouched.
              if (handleExternalLinkClick(e.nativeEvent, contentContainerRef.current)) {
                return;
              }

              // Footnote & endnote preview popover on internal note links
              const target = e.target as Element | null;
              const anchor = target?.closest('a');
              if (anchor && contentContainerRef.current?.contains(anchor)) {
                const href = anchor.getAttribute('href') || '';
                const epubType = anchor.getAttribute('epub:type') || '';
                const role = anchor.getAttribute('role') || '';
                const isFootnote =
                  href.includes('#') ||
                  epubType.includes('noteref') ||
                  role.includes('doc-noteref');

                if (isFootnote && href.includes('#')) {
                  const targetId = href.split('#')[1];
                  if (targetId) {
                    const targetEl = contentContainerRef.current?.querySelector(`#${CSS.escape(targetId)}`);
                    if (targetEl) {
                      e.preventDefault();
                      e.stopPropagation();
                      setActiveFootnote({
                        title: anchor.textContent?.trim() || 'Footnote',
                        content: sanitizeChapterHtml(targetEl.innerHTML),
                        anchorRect: anchor.getBoundingClientRect(),
                        targetId,
                      });
                      return;
                    }
                  }
                }
              }
            }}
            className={`premium-content-container premium-content-container--${width} ${twoPageView ? 'premium-content-container--two-page' : ''} ${isPaginated ? 'premium-content-container--paginated' : ''}`}
          >
            {pageFlipEnabled && !paper && !isHorizontalPaging ? (
              /* Page flip mode */
              <PageFlipEngine
                ref={pageFlipRef}
                currentContent={currentChapter.content}
                chapterIndex={currentIndex}
                nextContent={nextChapterContent}
                prevContent={prevChapterContent}
                flipSpeed={pageFlipSpeed}
                enabled={pageFlipEnabled}
                animationStyle={animationStyle === 'curl' || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : animationStyle}
                onFlipComplete={handleFlipComplete}
                onRendered={applyAnnotationsNow}
                className={`premium-chapter-page ${currentIndex === 0 ? 'premium-chapter-page--first' : ''}`}
              />
            ) : (
              /* Standard & Two-Page spread layout */
              <div
                className={`premium-chapter-page ${currentIndex === 0 ? 'premium-chapter-page--first' : ''}`}
                data-chapter-index={currentIndex}
              >
                {detectedEra && (
                  <div className="flex justify-center mb-3">
                    <div className="reader-in-universe-era-badge">
                      <Calendar size={13} className="text-amber-500 shrink-0" />
                      <span>{detectedEra}</span>
                    </div>
                  </div>
                )}
                <ChapterHtml content={currentChapter.content} isFirstPage={currentIndex === 0} />
              </div>
            )}

            {/* Doodle Canvas Overlay — remains mounted so drawings stay visible when not in drawing mode */}
            <DoodleCanvas
              bookId={bookId}
              pageId={currentPageId}
              containerRef={contentContainerRef}
            />
          </div>

          {/* Wide-Margin Marginalia Rail (Physical Scriptorium Mode) */}
          {marginaliaEnabled && !isAndroid && chapterMarginNotes.length > 0 && (
            <aside className="marginalia-rail shrink-0" aria-label="Margin Notes">
              {chapterMarginNotes.map((note) => (
                <div
                  key={note.id}
                  className="marginalia-note-card cursor-pointer"
                  onClick={() => {
                    if (note.id) {
                      scrollToAnnotationMark(contentContainerRef.current || document.body, note.id);
                    }
                  }}
                >
                  <div className="marginalia-card-header">
                    <span className="marginalia-tag">
                      <span className="marginalia-color-dot" style={{ backgroundColor: note.color }} />
                      <span>{note.annotationType}</span>
                    </span>
                  </div>
                  {note.selectedText && (
                    <div className="marginalia-quote">
                      "{note.selectedText}"
                    </div>
                  )}
                  <div className="marginalia-note-text">
                    {parseNotePreview(note.noteContent)}
                  </div>
                </div>
              ))}
            </aside>
          )}
        </div>
      </div>
      )}

      {/* Doodle Toolbar (floating, only when active) */}
      {isDoodleMode && <DoodleToolbar />}

      {/* Text Selection Toolbar */}
      {!isDoodleMode && (
        <TextSelectionToolbar
          bookId={bookId}
          currentLocation={`chapter_${currentIndex}`}
        />
      )}

      {/* Rich Hover Annotation / Definition Tooltip */}
      <ReaderAnnotationTooltip />

      {/* Right-click Context Menu (Desktop only) */}
      {!isAndroid && contextMenuPos && (
        <ReaderContextMenu
          x={contextMenuPos.x}
          y={contextMenuPos.y}
          selectedText={contextMenuPos.selectedText}
          isFocusMode={isFocusMode}
          isFullscreen={isFullscreen}
          isBookmarked={isCurrentChapterBookmarked}
          onClose={() => setContextMenuPos(null)}
          onSearchInBook={(query) => {
            if (query) {
              setPendingSearchQuery(query);
            }
            setSidebarTab('search');
          }}
          onOpenToc={() => setSidebarTab('toc')}
          onOpenBookmarks={() => setSidebarTab('bookmarks')}
          onOpenHighlights={() => setSidebarTab('highlights')}
          onToggleBookmark={handleToggleBookmark}
          onToggleFocusMode={toggleFocusMode}
          onToggleFullscreen={toggleFullscreen}
          onNextPage={nextPage}
          onPrevPage={prevPage}
          onCopy={handleCopySelection}
          onOpenSettings={() => setTopBarVisible(true)}
        />
      )}



      {previewing && !isSidebarOpen && (
        <div role="group" aria-label="Reading place" className="reading-return">
          <button type="button" disabled={isLoading} onClick={() => void endPreview(false)}>← Back to my place</button>
          <button type="button" disabled={isLoading} onClick={() => void endPreview(true)}>Stay here</button>
        </div>
      )}

      {/* Floating Navigation Arrows */}
      {!isFocusMode && !continuousFlow && (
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

      {/* Android Left-Edge Brightness HUD */}
      {isAndroid && brightnessHudValue !== null && (
        <div
          className="premium-brightness-hud fixed top-1/2 left-6 -translate-y-1/2 z-50 flex items-center gap-2 rounded-full bg-[var(--bg-elevated)]/95 border border-[var(--ui-border)] px-3.5 py-2 shadow-lg text-xs font-semibold text-[var(--text-primary)] pointer-events-none backdrop-blur-md"
          role="status"
          aria-live="polite"
        >
          <Sun className="w-4 h-4 text-amber-500" />
          <span>{Math.round(brightnessHudValue * 100)}%</span>
        </div>
      )}

      {/* Desktop Ctrl+F Floating In-Page Find Bar */}
      {!isAndroid && isQuickFindOpen && (
        <div
          className="premium-quick-find fixed top-16 right-6 z-50 flex items-center gap-2 rounded-xl border border-[var(--ui-border)] bg-[var(--bg-elevated)]/95 px-3 py-2 shadow-xl backdrop-blur-xl text-xs text-[var(--text-primary)]"
          role="search"
          aria-label="Find in chapter"
        >
          <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
          <input
            ref={quickFindInputRef}
            type="text"
            value={quickFindQuery}
            onChange={(e) => setQuickFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goToQuickFindMatch(e.shiftKey ? quickFindActiveIndex - 1 : quickFindActiveIndex + 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setQuickFindOpen(false);
              }
            }}
            placeholder="Find in chapter..."
            aria-label="Find in chapter"
            className="w-44 bg-transparent outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
          />
          <span className="tabular-nums text-[11px] text-[var(--text-secondary)] min-w-[54px] text-right">
            {quickFindQuery.trim()
              ? quickFindMatchCount > 0
                ? `${quickFindActiveIndex + 1} / ${quickFindMatchCount}`
                : '0 matches'
              : ''}
          </span>
          <button
            type="button"
            onClick={() => goToQuickFindMatch(quickFindActiveIndex - 1)}
            disabled={quickFindMatchCount === 0}
            aria-label="Previous match"
            title="Previous (Shift+Enter)"
            className="p-1 rounded hover:bg-[var(--bg-tertiary)] disabled:opacity-40"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => goToQuickFindMatch(quickFindActiveIndex + 1)}
            disabled={quickFindMatchCount === 0}
            aria-label="Next match"
            title="Next (Enter)"
            className="p-1 rounded hover:bg-[var(--bg-tertiary)] disabled:opacity-40"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingSearchQuery(quickFindQuery);
              setSidebarTab('search');
              setQuickFindOpen(false);
            }}
            className="px-2 py-1 rounded-md bg-[var(--bg-tertiary)] hover:opacity-85 font-medium whitespace-nowrap"
          >
            All chapters
          </button>
          <button
            type="button"
            onClick={() => setQuickFindOpen(false)}
            aria-label="Close quick find"
            className="p-1 rounded hover:bg-[var(--bg-tertiary)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Android Bottom Quick Bar */}
      {isAndroid && !isFocusMode && (() => {
        const totalChapters = Math.max(1, metadata?.total_chapters ?? 1);
        const activeChapterIdx = androidScrubIndex ?? currentIndex;
        const scrubPct = totalChapters > 1 ? (activeChapterIdx / (totalChapters - 1)) * 100 : 100;
        const isDarkReaderTheme = readingSettings.theme === 'dark' || readingSettings.theme === 'black' || readingSettings.theme === 'paper-dark';
        return (
          <div
            className={`premium-android-bottom-bar ${isTopBarVisible ? '' : 'premium-android-bottom-bar--hidden'}`}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums shrink-0 bg-[color-mix(in_srgb,var(--ui-focus)_12%,var(--bg-secondary))] text-[var(--ui-focus)] border border-[color-mix(in_srgb,var(--ui-focus)_25%,transparent)]">
                  Ch. {activeChapterIdx + 1} / {totalChapters}
                </span>
                <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
                  {chapterSubtitle}
                </span>
              </div>
              {typeof progressPercentage === 'number' && progressPercentage > 0 && (
                <span className="shrink-0 text-[11px] font-bold tabular-nums text-[var(--text-primary)]">
                  {Math.round(progressPercentage)}%
                </span>
              )}
            </div>

            <input
              type="range"
              min={0}
              max={Math.max(0, totalChapters - 1)}
              value={activeChapterIdx}
              aria-label="Chapter scrubber"
              style={{ '--scrub-progress': `${scrubPct}%` } as React.CSSProperties}
              onPointerDown={() => { isAndroidScrubbingRef.current = true; }}
              onChange={(e) => {
                const nextIdx = Number(e.target.value);
                setAndroidScrubIndex(nextIdx);
                if (!isAndroidScrubbingRef.current) {
                  void loadChapter(nextIdx);
                  setAndroidScrubIndex(null);
                }
              }}
              onPointerUp={() => {
                isAndroidScrubbingRef.current = false;
                if (androidScrubIndex !== null) {
                  void loadChapter(androidScrubIndex);
                  setAndroidScrubIndex(null);
                }
              }}
              onTouchEnd={() => {
                isAndroidScrubbingRef.current = false;
                if (androidScrubIndex !== null) {
                  void loadChapter(androidScrubIndex);
                  setAndroidScrubIndex(null);
                }
              }}
              onMouseUp={() => {
                isAndroidScrubbingRef.current = false;
                if (androidScrubIndex !== null) {
                  void loadChapter(androidScrubIndex);
                  setAndroidScrubIndex(null);
                }
              }}
              className="premium-android-scrubber w-full mb-2.5"
            />

            <div className="grid grid-cols-5 gap-1 pt-1.5 border-t border-[color-mix(in_srgb,var(--ui-border)_55%,transparent)]">
              <button
                type="button"
                onClick={() => void prevChapter(true)}
                disabled={currentIndex <= 0}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-xl text-[var(--text-primary)] active:scale-95 active:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] disabled:opacity-35 transition-all"
                aria-label="Previous chapter"
              >
                <ChevronLeft className="w-[17px] h-[17px]" />
                <span className="text-[10.5px] font-medium leading-none">Prev</span>
              </button>

              <button
                type="button"
                onClick={() => setSidebarTab('toc')}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-xl text-[var(--text-primary)] active:scale-95 active:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] transition-all"
                aria-label="Table of Contents"
              >
                <List className="w-[17px] h-[17px]" />
                <span className="text-[10.5px] font-medium leading-none">Contents</span>
              </button>

              <button
                type="button"
                onClick={() => setQuickSettingsOpen(true)}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-xl text-[var(--text-primary)] active:scale-95 active:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] transition-all"
                aria-label="Typography settings"
              >
                <span className="font-serif font-bold text-[15px] leading-[17px] text-[var(--ui-focus)]">Aa</span>
                <span className="text-[10.5px] font-medium leading-none">Display</span>
              </button>

              <button
                type="button"
                onClick={() => useReadingSettings.getState().toggleTheme()}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-xl text-[var(--text-primary)] active:scale-95 active:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] transition-all"
                aria-label="Toggle theme"
              >
                {isDarkReaderTheme ? (
                  <Sun className="w-[17px] h-[17px]" />
                ) : (
                  <Moon className="w-[17px] h-[17px]" />
                )}
                <span className="text-[10.5px] font-medium leading-none">Theme</span>
              </button>

              <button
                type="button"
                onClick={() => void nextChapter()}
                disabled={metadata ? currentIndex >= metadata.total_chapters - 1 : false}
                className="flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-xl text-[var(--text-primary)] active:scale-95 active:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] disabled:opacity-35 transition-all"
                aria-label="Next chapter"
              >
                <ChevronRight className="w-[17px] h-[17px]" />
                <span className="text-[10.5px] font-medium leading-none">Next</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* Reading Progress Indicator with dynamic Kindle-style pacing */}
      <ReadingProgressIndicator
          bookId={bookId}
          progressPercentage={progressPercentage}
          isVisible={!isFocusMode && (!isAndroid || !isTopBarVisible)}
          pausePacing={previewing || isLoading || isSidebarOpen || isReaderSettingsOpen || isQuickFindOpen}
          chapterWordCount={chapterWordCount}
          chapterProgress={chapterProgressFraction}
          totalChapters={metadata?.total_chapters}
          currentChapterIndex={currentIndex}
          totalBookWords={totalBookWords}
          onNavigateToChapter={loadChapter}
          chapterTitles={toc.map(t => t.label)}
        />

      {/* Sidebar */}
      <PremiumSidebar
        bookId={bookId}
        currentIndex={currentIndex}
        totalChapters={metadata?.total_chapters}
        bookTitle={metadata?.title || readerContent?.title}
        format="epub"
        activePovCharacter={activePovCharacter}
        onNavigate={(idx,term,snippet) => {
          if (term || snippet) explore(idx,term,snippet);
          else void loadChapter(idx,null);
        }}
        onStartSinglePovArc={(char, indices) => {
          setActivePovCharacter(char);
          setPovChapterIndices(indices);
          if (!indices.includes(currentIndex) && indices.length > 0) {
            void loadChapter(indices[0]);
          }
        }}
        onExitSinglePovArc={() => {
          setActivePovCharacter(null);
          setPovChapterIndices([]);
        }}
      />

      {/* TTS Audiobook UI */}
      <TTSControlBar
        contentRef={contentContainerRef}
        onChapterEnd={() => {
          const lastIndex = (metadata?.total_chapters ?? 1) - 1;
          if (autoAdvance && currentIndex < lastIndex) {
            loadChapter(currentIndex + 1);
          }
        }}
        contentKey={currentIndex}
      />

      {/* Footnote & Endnote Floating Popover */}
      {activeFootnote && (
        <FootnotePopover
          title={activeFootnote.title}
          content={activeFootnote.content}
          anchorRect={activeFootnote.anchorRect}
          onClose={() => setActiveFootnote(null)}
          onJump={activeFootnote.targetId ? () => {
            const targetEl = contentContainerRef.current?.querySelector(`#${CSS.escape(activeFootnote.targetId!)}`);
            if (targetEl) {
              beginPreview();
              if (canvasRef.current) scrollElementToCenter(canvasRef.current,targetEl as HTMLElement,isHorizontalPaging,
                window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
            }
          } : undefined}
        />
      )}

      {/* Bedtime Sleep Timer Screen Dimmer & Night Veil */}
      <BedtimeNightVeil onCloseReader={handleClose} />

      {/* Single-POV Arc Floating Pill */}
      {activePovCharacter && povChapterIndices.length > 0 && (
        <div className="reader-pov-arc-pill shadow-xl">
          <span className="w-2.5 h-2.5 rounded-full bg-[var(--ui-focus,#eab308)] animate-pulse shrink-0" />
          <span>
            POV Arc: <strong>{activePovCharacter}</strong> ({getPovArcProgress(currentIndex, povChapterIndices).currentStep} of {povChapterIndices.length})
          </span>
          <button
            type="button"
            onClick={() => {
              setActivePovCharacter(null);
              setPovChapterIndices([]);
            }}
            className="ml-2 px-2.5 py-0.5 rounded-full bg-gradient-to-b from-[var(--ui-focus)] via-[var(--ui-focus)] to-[color-mix(in_srgb,var(--ui-focus)_88%,black)] text-white text-[11px] font-bold hover:brightness-105 transition-all shadow-xs cursor-pointer border-t border-white/20"
          >
            Exit Arc
          </button>
        </div>
      )}

      {/* Slide-Over Cartography HUD (Interactive Book Map Viewer) — desktop only */}
      {!isAndroid && (
        <CartographyHUD
          bookId={bookId}
          bookTitle={metadata?.title || readerContent?.title}
          currentChapterIndex={currentIndex}
          isOpen={isMapHUDOpen}
          onClose={() => setIsMapHUDOpen(false)}
        />
      )}

      {/* Spaced Repetition Vocabulary Review Modal — desktop only */}
      {!isAndroid && (
        <VocabularyReviewModal
          bookId={bookId}
          bookTitle={metadata?.title || readerContent?.title}
          isOpen={isVocabModalOpen}
          onClose={() => setIsVocabModalOpen(false)}
        />
      )}
    </div>
  );
}
