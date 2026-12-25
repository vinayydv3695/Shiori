import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockApi,
  mockScrollCanvasToSearchTerm,
  observerCallbacks,
  scrollIntoViewSpy,
} = vi.hoisted(() => ({
  mockApi: {
    getBookChapter: vi.fn(),
    getEpubResource: vi.fn(),
    getEpubImageSizes: vi.fn(),
    getAnnotations: vi.fn(),
  },
  mockScrollCanvasToSearchTerm: vi.fn(() => true),
  observerCallbacks: [] as Array<IntersectionObserverCallback>,
  scrollIntoViewSpy: vi.fn(),
}));

vi.mock('@/lib/tauri', () => ({
  api: mockApi,
  isAndroid: false,
  isTauri: false,
  getEpubResourceUrl: vi.fn((bookId: number, path: string) => `shiori-epub://${bookId}/${path}`),
}));

vi.mock('@/lib/sceneHighlight', () => ({
  scrollCanvasToSearchTerm: mockScrollCanvasToSearchTerm,
  findBestMatchingBlock: vi.fn(() => null),
}));

vi.mock('@/lib/highlightAnnotations', () => ({
  applyHighlightsToDOM: vi.fn(),
  scrollToAnnotationMark: vi.fn(() => false),
}));

vi.mock('@/lib/externalLinks', () => ({
  handleExternalLinkClick: vi.fn(() => false),
}));

vi.mock('@/lib/selectionLock', () => ({
  isSelectionOrNoteActive: vi.fn(() => false),
  isTouchOnSelectionOrModal: vi.fn(() => false),
}));

vi.mock('@/components/reader/DoodleCanvas', () => ({
  default: () => null,
  DoodleCanvas: () => null,
}));

import { ContinuousEpubView } from '@/components/reader/ContinuousEpubView';

const metadata = {
  title: 'Test Book',
  author: 'Tester',
  total_chapters: 4,
  format: 'epub',
} as any;

describe('ContinuousEpubView scroll yank prevention', () => {
  let originalScrollIntoView: typeof Element.prototype.scrollIntoView;
  let originalScrollTo: typeof Element.prototype.scrollTo;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    observerCallbacks.length = 0;

    originalScrollIntoView = Element.prototype.scrollIntoView;
    originalScrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollIntoView = scrollIntoViewSpy;
    Element.prototype.scrollTo = vi.fn();

    vi.stubGlobal(
      'IntersectionObserver',
      class {
        callback: IntersectionObserverCallback;
        constructor(cb: IntersectionObserverCallback) {
          this.callback = cb;
          observerCallbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    mockApi.getAnnotations.mockResolvedValue([]);
    mockApi.getEpubImageSizes.mockResolvedValue([]);
    mockApi.getBookChapter.mockImplementation(async (_bookId: number, idx: number) => ({
      index: idx,
      title: `Chapter ${idx + 1}`,
      content: `<p>Chapter ${idx + 1} content with dragon keyword.</p>`,
      location: `chapter_${idx}`,
    }));
  });

  afterEach(() => {
    cleanup();
    Element.prototype.scrollIntoView = originalScrollIntoView;
    Element.prototype.scrollTo = originalScrollTo;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the reader’s new position when they scroll immediately after restoring a book', async () => {
    render(<ContinuousEpubView bookId={101} metadata={metadata}
      initialChapterIndex={0} initialScrollRatio={0.4} onChapterChange={vi.fn()}
      widthClass="medium" isFocusMode={false} navigationKey={1} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const scroll = vi.mocked(Element.prototype.scrollTo);
    expect(scroll).toHaveBeenCalled();
    const container = scroll.mock.contexts[0] as HTMLElement;
    container.scrollTop = 250;
    scroll.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(scroll).not.toHaveBeenCalled();
  });

  it('does not call smooth scrollIntoView when IntersectionObserver updates initialChapterIndex via onChapterChange', async () => {
    const onChapterChange = vi.fn();
    const { container, rerender } = render(
      <ContinuousEpubView
        bookId={101}
        metadata={metadata}
        initialChapterIndex={0}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        navigationKey={1}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });

    expect(container.querySelector('[data-chapter-index="0"]')).toBeInTheDocument();
    scrollIntoViewSpy.mockClear();

    // Simulate user scrolling down to trigger loadMoreChapters('down')
    const scrollContainer = container.querySelector('.premium-reading-canvas') as HTMLDivElement;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 700, configurable: true });

    await act(async () => {
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(50);
    });

    const ch0 = container.querySelector('[data-chapter-index="0"]') as HTMLElement;
    const ch1 = container.querySelector('[data-chapter-index="1"]') as HTMLElement;
    expect(ch1).toBeInTheDocument();

    // Simulate IntersectionObserver observing chapter 1 as most visible
    await act(async () => {
      const latestCb = observerCallbacks[observerCallbacks.length - 1];
      latestCb(
        [
          {
            target: ch0,
            isIntersecting: true,
            intersectionRect: { height: 100 } as DOMRectReadOnly,
          } as unknown as IntersectionObserverEntry,
          {
            target: ch1,
            isIntersecting: true,
            intersectionRect: { height: 600 } as DOMRectReadOnly,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(onChapterChange).toHaveBeenCalledWith(1);

    // Parent feeds currentIndex=1 back as initialChapterIndex WITHOUT changing navigationKey
    rerender(
      <ContinuousEpubView
        bookId={101}
        metadata={metadata}
        initialChapterIndex={1}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        navigationKey={1}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Must NOT yank user back to top of chapter 1
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();

    // Explicit external jump (TOC / Next / Prev) bumping navigationKey MUST scroll to target chapter
    rerender(
      <ContinuousEpubView
        bookId={101}
        metadata={metadata}
        initialChapterIndex={0}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        navigationKey={2}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  });

  it('scrolls to searchTerm when searchTerm changes and does not re-yank on subsequent scroll commits', async () => {
    const onChapterChange = vi.fn();
    const { container, rerender } = render(
      <ContinuousEpubView
        bookId={102}
        metadata={metadata}
        initialChapterIndex={0}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        searchTerm={null}
        navigationKey={1}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });

    mockScrollCanvasToSearchTerm.mockClear();

    // Trigger search term update
    rerender(
      <ContinuousEpubView
        bookId={102}
        metadata={metadata}
        initialChapterIndex={0}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        searchTerm="dragon"
        navigationKey={2}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });

    expect(mockScrollCanvasToSearchTerm).toHaveBeenCalled();
    mockScrollCanvasToSearchTerm.mockClear();

    // Scroll down to load chapter 1 while searchTerm remains active
    const scrollContainer = container.querySelector('.premium-reading-canvas') as HTMLDivElement;
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 700, configurable: true });

    await act(async () => {
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(100);
    });

    const ch0 = container.querySelector('[data-chapter-index="0"]') as HTMLElement;
    const ch1 = container.querySelector('[data-chapter-index="1"]') as HTMLElement;
    expect(ch1).toBeInTheDocument();

    await act(async () => {
      const latestCb = observerCallbacks[observerCallbacks.length - 1];
      latestCb(
        [
          {
            target: ch0,
            isIntersecting: true,
            intersectionRect: { height: 100 } as DOMRectReadOnly,
          } as unknown as IntersectionObserverEntry,
          {
            target: ch1,
            isIntersecting: true,
            intersectionRect: { height: 600 } as DOMRectReadOnly,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(onChapterChange).toHaveBeenCalledWith(1);

    rerender(
      <ContinuousEpubView
        bookId={102}
        metadata={metadata}
        initialChapterIndex={1}
        onChapterChange={onChapterChange}
        widthClass="medium"
        isFocusMode={false}
        searchTerm="dragon"
        navigationKey={2}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(150);
    });

    // Normal scroll into chapter 1 with an active search highlight must NOT yank
    expect(mockScrollCanvasToSearchTerm).not.toHaveBeenCalled();
  });
});
