import { charactersInExcerpt } from './characterTracker';
import { api } from '@/lib/tauri';
import { logger } from '@/lib/logger';
import { getChapterCatchUpRecap } from '@/lib/ai/aiClient';

export interface ChapterCatchUpData {
  bookId: number;
  chapterIndex: number;
  chapterTitle: string;
  daysSinceRead: number;
  openingScene: string;
  keyMoments: string[];
  closingScene: string;
  activeCharacters: string[];
  rawExcerpt: string;
}

/**
 * Check if the user hasn't opened this book in 2+ days (48 hours)
 */
export function checkHiatus(lastRead?: string | null): { isHiatus: boolean; daysAgo: number; hoursAgo: number } {
  if (!lastRead) return { isHiatus: false, daysAgo: 0, hoursAgo: 0 };

  try {
    const lastDate = new Date(lastRead).getTime();
    if (isNaN(lastDate)) return { isHiatus: false, daysAgo: 0, hoursAgo: 0 };

    const diffMs = Date.now() - lastDate;
    const hoursAgo = Math.floor(diffMs / (1000 * 60 * 60));
    const daysAgo = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    return {
      isHiatus: hoursAgo >= 48,
      daysAgo,
      hoursAgo,
    };
  } catch {
    return { isHiatus: false, daysAgo: 0, hoursAgo: 0 };
  }
}

const ACTION_VERB_REGEX = /\b(said|asked|replied|shouted|whispered|screamed|revealed|discovered|realized|decided|escaped|struck|killed|murdered|stabbed|shot|entered|arrived|fled|stood|turned|faced|grabbed|pulled|confessed|kissed|cried|collapsed)\b/i;

/**
 * Fast, 100% offline extractive summarization of a chapter's key narrative beats.
 */
export async function getChapterCatchUpData(
  bookId: number,
  currentChapterIndex: number,
  lastRead?: string,
  prefix = ''
): Promise<ChapterCatchUpData | null> {
  try {
    if (!Number.isSafeInteger(currentChapterIndex) || currentChapterIndex < 0) return null;
    let targetChapterIdx = currentChapterIndex;
    let doc: Document | undefined;
    // EPUB spines often separate illustrations from the surrounding prose.
    for (; targetChapterIdx >= Math.max(0, currentChapterIndex - 6); targetChapterIdx--) {
      const html = targetChapterIdx === currentChapterIndex
        ? prefix : (await api.getBookChapter(bookId, targetChapterIdx))?.content;
      if (!html) continue;
      const candidate = new DOMParser().parseFromString(html, 'text/html');
      candidate.querySelectorAll('script,style,nav,header,footer,[hidden],aside,[role="doc-toc"]').forEach(el => el.remove());
      if ((candidate.body.textContent?.trim().length ?? 0) < 50) continue;
      doc = candidate;
      break;
    }
    if (!doc) return null;
    const titleEl = doc.querySelector('h1, h2, h3, .chapter-title, .title');
    const chapterTitle =
      titleEl?.textContent?.trim() || `Chapter ${targetChapterIdx + 1}`;

    const rawParagraphs = Array.from(doc.querySelectorAll('p,blockquote:not(:has(p))'))
      .map((p) => p.textContent?.trim() || '')
      .filter((p) => p.length >= 25);

    const fullText = (Array.from(doc.querySelectorAll('p,blockquote:not(:has(p))'))
      .map(el => el.textContent).join(' ') || doc.body.textContent || '').replace(/\s+/g, ' ').trim();
    if (!fullText || fullText.length < 50) return null;

    const hiatusInfo = checkHiatus(lastRead);

    // 1. Opening Scene
    const openingParagraphs = rawParagraphs.slice(0, 1).join(' ');
    const openingScene =
      openingParagraphs.length > 320
        ? openingParagraphs.slice(0, 310).replace(/\s+\S*$/, '') + '...'
        : openingParagraphs || fullText.slice(0, 250);

    // 2. Closing Scene / Cliffhanger
    const lastParagraph = rawParagraphs[rawParagraphs.length - 1] || '';
    const closingScene =
      lastParagraph.length > 300
        ? lastParagraph.slice(0, 290).replace(/\s+\S*$/, '') + '...'
        : lastParagraph;

    // 3. Key Narrative Moments / Sentences
    const sentences = fullText.split(/(?<=[.!?])\s+(?=[A-Z0-9"“'‘])/);
    const candidateMoments: { score: number; text: string; idx: number }[] = [];

    for (let idx = 0; idx < sentences.length; idx++) {
      const s = sentences[idx].trim();
      if (s.length < 35 || s.length > 250) continue;

      let score = 0;
      // High action or dialogue verbs
      if (ACTION_VERB_REGEX.test(s)) score += 4;
      // Dialogue quotes
      if (/["“][^"”]{5,}["”]/.test(s)) score += 3;
      // Character names or capitalization mid-sentence
      if (/[a-z]\s+[A-Z][a-z]+/.test(s)) score += 2;

      // Penalize boilerplate, chapter titles, page numbers
      if (/chapter\s+\d+|page\s+\d+|all rights reserved/i.test(s)) score -= 10;

      if (score >= 4) {
        candidateMoments.push({ score, text: s, idx });
      }
    }

    candidateMoments.sort((a, b) => b.score - a.score);
    // Take up to 4 distinctive moments
    const keyMoments = candidateMoments
      .filter(({ text }) => !closingScene.includes(text))
      .slice(0, 4).sort((a, b) => a.idx - b.idx).map(m => m.text);
    const activeCharacters = charactersInExcerpt(doc.body.innerHTML).slice(0, 6).map(c => c.name);

    return {
      bookId,
      chapterIndex: targetChapterIdx,
      chapterTitle,
      daysSinceRead: hiatusInfo.daysAgo,
      openingScene: keyMoments.some(text => openingScene.includes(text)) ? '' : openingScene,
      keyMoments,
      closingScene: openingScene.includes(closingScene) && !keyMoments.length ? '' : closingScene,
      activeCharacters,
      rawExcerpt: fullText.slice(-4500),
    };
  } catch (err) {
    logger.warn('[catchUpService] Failed to extract chapter catch-up data:', err);
    return null;
  }
}

/**
 * Generate AI-enhanced excerpt recap if user has AI configured
 */
export async function generateAICatchUpRecap(
  bookTitle: string,
  chapterTitle: string,
  rawExcerpt: string
): Promise<string> {
  return getChapterCatchUpRecap(bookTitle, chapterTitle, rawExcerpt);
}
