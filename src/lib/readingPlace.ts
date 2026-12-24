// UTF-16 offsets match Range offsets and survive rewrapping, font changes
// and highlights that split a text node into several spans.
export type ReadingPlace = { chapter: number; ratio: number; offset?: number };

export function encodePlace(place: ReadingPlace, block = -1) {
  const { chapter, offset } = place;
  const ratio = Math.max(0, Math.min(1, place.ratio));
  if (!ratio && !offset) return `chapter_${chapter}`;
  return (
    `chapter_${chapter}:scroll_${ratio.toFixed(6)}` +
    (block >= 0 ? ':b' + block : '') +
    (offset !== undefined ? ':t' + offset : '')
  );
}

export function decodeOffset(location: string | null | undefined, chapter: number) {
  const match = /^chapter_(\d+):scroll_[\d.]+(?::b\d+)?:t(\d+)$/.exec(location ?? '');
  if (!match || Number(match[1]) !== chapter) return undefined;
  const offset = Number(match[2]);
  return Number.isSafeInteger(offset) ? offset : undefined;
}

const horizontal = (canvas: HTMLElement) =>
  canvas.matches('.premium-reading-canvas--paginated,.premium-reading-canvas--two-page');
function* textNodes(canvas: HTMLElement, chapter: number) {
  const root = canvas.querySelector(`[data-chapter-index="${chapter}"] .premium-chapter-content`);
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('script,style,button,[hidden],[aria-hidden="true"]')) continue;
    yield node as Text;
  }
}

export function capturePlace(canvas: HTMLElement, chapter: number): ReadingPlace {
  const paged = horizontal(canvas);
  const bounds = canvas.getBoundingClientRect();
  const pages = canvas.querySelectorAll<HTMLElement>('[data-chapter-index]');
  const active =
    !paged && pages.length > 1
      ? Array.from(pages).find((el) => el.getBoundingClientRect().bottom > bounds.top)
      : undefined;
  if (active) chapter = Number(active.dataset.chapterIndex);
  const fraction = paged
    ? canvas.scrollLeft / Math.max(1, canvas.scrollWidth - canvas.clientWidth)
    : active
      ? (bounds.top - active.getBoundingClientRect().top) / Math.max(1, active.scrollHeight)
      : canvas.scrollTop / Math.max(1, canvas.scrollHeight - canvas.clientHeight);
  const place: ReadingPlace = { chapter, ratio: Math.min(1, Math.max(0, fraction)) };
  const range = document.createRange();
  if (!bounds.width || !bounds.height || !range.getClientRects) return place;
  let offset = 0;
  for (const node of textNodes(canvas, chapter)) {
    const start = offset;
    offset += node.length;
    if (!node.data.trim()) continue;
    range.setStart(node, 0);
    const reachesView = (end: number) => {
      range.setEnd(node, end);
      return Array.from(range.getClientRects()).some(
        (r) =>
          r.width &&
          r.height &&
          (paged
            ? r.right > bounds.left && r.left < bounds.right
            : r.bottom > bounds.top && r.top < bounds.bottom),
      );
    };
    if (!reachesView(node.length)) continue;
    let lo = 0,
      hi = node.length;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (reachesView(mid)) hi = mid;
      else lo = mid;
    }
    return { ...place, offset: start + lo };
  }
  return place;
}

export function restorePlace(canvas: HTMLElement, place: ReadingPlace): boolean {
  if (place.offset === undefined) return false;
  let offset = place.offset;
  for (const node of textNodes(canvas, place.chapter)) {
    if (offset >= node.length) {
      offset -= node.length;
      continue;
    }
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    const rect = range.getClientRects?.()[0];
    if (!rect?.height || !canvas.clientWidth) return false;
    const bounds = canvas.getBoundingClientRect();
    if (horizontal(canvas)) {
      const x = canvas.scrollLeft + rect.left - bounds.left;
      canvas.scrollTo({
        top: 0,
        left: Math.max(0, Math.floor(x / canvas.clientWidth) * canvas.clientWidth),
        behavior: 'instant',
      });
    } else {
      canvas.scrollTop = Math.max(0, canvas.scrollTop + rect.top - bounds.top - 2);
    }
    return true;
  }
  return false;
}
