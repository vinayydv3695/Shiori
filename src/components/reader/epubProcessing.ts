import { findBestMatchingBlock } from '@/lib/sceneHighlight';
import { api, getEpubResourceUrl } from '@/lib/tauri';
import { escapeHtml } from '@/lib/sanitize';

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
