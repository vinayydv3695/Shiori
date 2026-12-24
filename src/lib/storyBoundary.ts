import { useLayoutEffect, useState } from 'react';

export interface StoryBoundary {
  chapter: number;
  // Only text that has already crossed the leading edge of the reading pane.
  prefix: string;
}

export function readBoundary(index: number, root: ParentNode = document): StoryBoundary {
  const chapter = Number.isSafeInteger(index) && index >= 0 ? index : 0;
  const empty = { chapter, prefix: '' };
  const canvas = root.querySelector<HTMLElement>('.premium-reading-canvas');
  if (!canvas) return empty;
  const viewport = canvas.getBoundingClientRect();
  if (!viewport.width || !viewport.height) return empty;
  const horizontal = canvas.matches('.premium-reading-canvas--paginated,.premium-reading-canvas--two-page');
  // Continuous mode can mark the next chapter active before the last paragraph
  // of the previous chapter has left the screen.
  const anchor = Array.from(canvas.querySelectorAll<HTMLElement>('[data-chapter-index]')).find((el) => {
    const rect = el.getBoundingClientRect();
    return rect.bottom > viewport.top && rect.top < viewport.bottom && rect.width > 0;
  });
  const visible = Number(anchor?.dataset.chapterIndex);
  const safe = Number.isSafeInteger(visible) && visible >= 0 ? Math.min(visible, chapter) : chapter;
  const content = canvas.querySelector<HTMLElement>(
    `[data-chapter-index="${safe}"] .premium-chapter-content`,
  );
  if (!content || canvas.classList.contains('opacity-50')) return { chapter: safe, prefix: '' };

  // Cut the DOM before the first visible line. Never estimate characters from
  // a scroll percentage: images and typography make that unsafe.
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  if (!range.getClientRects) return { chapter: safe, prefix: '' };
  const lines: string[] = [];
  let block: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      !parent ||
      parent.closest('script,style,nav,aside,header,footer,[hidden],[aria-hidden="true"],button,rt')
    )
      continue;
    const text = node.textContent ?? '';
    if (!text.trim()) {
      if (lines.length && parent.closest('p,li,div,blockquote,h1,h2,h3,h4') === block)
        lines[lines.length - 1] += ' ';
      continue;
    }
    const passed = (end: number) => {
      range.setStart(node!, 0);
      range.setEnd(node!, end);
      const rects = range.getClientRects();
      return (
        rects.length > 0 &&
        Array.from(rects).every((r) =>
          horizontal ? r.right <= viewport.left + 0.5 : r.bottom <= viewport.top + 0.5,
        )
      );
    };
    let count = text.length;
    if (!passed(count)) {
      let lo = 0,
        hi = count;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (passed(mid)) lo = mid;
        else hi = mid;
      }
      count = lo;
    }
    const container = parent.closest('p,li,div,blockquote,h1,h2,h3,h4');
    if (container !== block || !lines.length) lines.push('');
    block = container;
    lines[lines.length - 1] += text.slice(0, count);
    if (count < text.length) break;
  }
  const wrapper = document.createElement('div');
  for (const line of lines) {
    if (!line.trim()) continue;
    const p = document.createElement('p');
    p.textContent = line;
    wrapper.append(p);
  }
  return { chapter: safe, prefix: wrapper.innerHTML };
}

export function useStoryBoundary(bookId: number, index: number, open = true) {
  const [value, setValue] = useState<StoryBoundary | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setValue(null);
      return;
    }
    const canvas = document.querySelector('.premium-reading-canvas');
    let timer: ReturnType<typeof setTimeout>;
    function measure() {
      const next = readBoundary(index);
      setValue((old) => (old?.chapter === next.chapter && old.prefix === next.prefix ? old : next));
    }
    function changed() {
      clearTimeout(timer);
      setValue(null);
      timer = setTimeout(measure, 220);
    }
    measure();
    canvas?.addEventListener('scroll', changed, { passive: true });
    window.addEventListener('resize', changed);
    return () => {
      clearTimeout(timer);
      canvas?.removeEventListener('scroll', changed);
      window.removeEventListener('resize', changed);
    };
  }, [bookId, index, open]);
  return value;
}
