import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type HTMLAttributes, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LazyCover } from '../../../src/components/online/LazyCover';
import { ModernBookCard } from '../../../src/components/online/ModernBookCard';
import { OnlineBookSidePanel } from '../../../src/components/online/OnlineBookSidePanel';
import { resetCoverHostHealthForTests } from '../../../src/online-books/coverHostHealth';

const { fetchCoverForBook, getProxyUrl, mockInvoke } = vi.hoisted(() => ({
 fetchCoverForBook: vi.fn(),
 getProxyUrl: vi.fn((_source: string, url: string) => url),
 mockInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mockInvoke }));
vi.mock('../../../src/online-books/openlibrary/api', () => ({ fetchCoverForBook }));
vi.mock('../../../src/lib/tauri', () => ({ getProxyUrl, api: {} }));
vi.mock('../../../src/store/onlineDownloadStore', () => ({
 useOnlineDownloadStore: (selector: (state: { downloads: Record<string, never> }) => unknown) => selector({ downloads: {} }),
}));
vi.mock('../../../src/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('framer-motion', () => ({
 useInView: () => true,
 useDragControls: () => ({ start: vi.fn() }),
 AnimatePresence: ({ children }: { children: ReactNode }) => children,
 motion: {
 div: ({ children, className, style }: HTMLAttributes<HTMLDivElement>) => createElement('div', { className, style }, children),
 },
}));

afterEach(() => {
 cleanup();
 resetCoverHostHealthForTests();
 delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
 vi.unstubAllGlobals();
});

beforeEach(() => {
 vi.clearAllMocks();
 resetCoverHostHealthForTests();
 delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
 mockInvoke.mockResolvedValue(true);
 fetchCoverForBook.mockResolvedValue(null);
  vi.stubGlobal('IntersectionObserver', class {
    observe(target: Element) { this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
    unobserve() {}
    callback: IntersectionObserverCallback;
    constructor(callback: IntersectionObserverCallback) { this.callback = callback; }
  });
});

describe.each(['card', 'panel'] as const)('%s cover integration', (component) => {
 const original = 'https://cdn.example/original.jpg';
 const fallback = 'https://covers.example/fallback.jpg';
 const replacement = 'https://cdn.example/replacement.jpg';
 const title = 'Integration Book';
 const author = 'Cover Author';
 const cover = (coverUrl: string, source: 'royalroad' | 'scribblehub' = 'royalroad') => component === 'card'
 ? <ModernBookCard id="book-1" title={title} author={author} coverUrl={coverUrl} sourceId={source} />
 : <OnlineBookSidePanel book={{ title, author, coverUrl, source, downloadUrl: 'https://books.example/book-1' }} onClose={vi.fn()} onDownload={vi.fn()} />;

 it('shows a deferred fallback after image failure and attempts resolution only once', async () => {
 let resolve!: (url: string) => void;
 fetchCoverForBook.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
 const { rerender } = render(cover(original));
 fireEvent.error(await screen.findByRole('img', { name: title }));
 await waitFor(() => expect(fetchCoverForBook).toHaveBeenCalledExactlyOnceWith(title, author));
 expect(screen.queryByRole('img', { name: title })).toBeNull();

 await act(async () => { resolve(fallback); });
 const image = await screen.findByRole('img', { name: title });
 expect(image.getAttribute('src')).toBe(fallback);
 fireEvent.load(image);
 if (component === 'card') expect(image.classList.contains('opacity-100')).toBe(true);
 expect(image).toBeVisible();

 fireEvent.error(image);
 rerender(cover(original));
 await act(async () => {});
 expect(screen.queryByRole('img', { name: title })).toBeNull();
 expect(fetchCoverForBook).toHaveBeenCalledTimes(1);
 });

 it('shows the changed source after failure without accepting a stale fallback', async () => {
 let resolve!: (url: string) => void;
 fetchCoverForBook.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
 const { rerender } = render(cover(original));
 fireEvent.error(await screen.findByRole('img', { name: title }));
 await waitFor(() => expect(fetchCoverForBook).toHaveBeenCalledTimes(1));
 rerender(cover(replacement));
 await act(async () => { resolve(fallback); });
 const image = await screen.findByRole('img', { name: title });
 expect(image.getAttribute('src')).toBe(replacement);
 fireEvent.load(image);
 if (component === 'card') expect(image.classList.contains('opacity-100')).toBe(true);
 expect(image).toBeVisible();
 });

 it.each(['royalroad', 'scribblehub'] as const)('passes %s source identity for a CDN cover', async (source) => {
 render(cover(original, source));
 await waitFor(() => expect(getProxyUrl).toHaveBeenCalledWith(source, original));
 expect((await screen.findByRole('img', { name: title })).getAttribute('src')).toBe(original);
 expect(fetchCoverForBook).not.toHaveBeenCalled();
 });
});

describe('online book covers', () => {
  it('loads the new source after the previous source failed', async () => {
    const { rerender } = render(<LazyCover src="https://covers.example/old.jpg" alt="Book cover" />);
    const old = await screen.findByRole('img');
    fireEvent.error(old);
    rerender(<LazyCover src="https://covers.example/new.jpg" alt="Book cover" />);
    await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toBe('https://covers.example/new.jpg'));
    fireEvent.load(screen.getByRole('img'));
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://covers.example/new.jpg');
  });

  it('keeps an error placeholder without retrying the same URL', async () => {
    const onError = vi.fn();
    render(<LazyCover src="https://covers.example/broken.jpg" alt="Book cover" onError={onError} />);
    const image = await screen.findByRole('img');
    fireEvent.error(image);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('never renders an unprobed Gutenberg <img> when transitioning from offscreen to visible during 503 cooldown', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    mockInvoke.mockResolvedValue(false);
    let notifyIntersect: IntersectionObserverCallback | null = null;
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
      constructor(callback: IntersectionObserverCallback) { notifyIntersect = callback; }
    });

    const gutenbergCover = 'https://www.gutenberg.org/cache/epub/43/pg43.cover.medium.jpg';
    render(
      <ModernBookCard
        id="gutenberg-43"
        title="Dr. Jekyll"
        author="Stevenson"
        coverUrl={gutenbergCover}
        sourceId="gutenberg"
      />,
    );

    expect(screen.queryByRole('img')).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();

    await act(async () => {
      notifyIntersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

    expect(mockInvoke).toHaveBeenCalledWith('probe_cover_host', { url: gutenbergCover });
    expect(screen.queryByRole('img')).toBeNull();
    await waitFor(() => expect(fetchCoverForBook).toHaveBeenCalledWith('Dr. Jekyll', 'Stevenson'));
    expect(screen.queryByRole('img')).toBeNull();
  });
});
