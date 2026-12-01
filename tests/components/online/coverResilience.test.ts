import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
}));

import {
  ensureCoverHostReady,
  isCoverHostCoolingDown,
  recordCoverHostFailure,
  recordCoverHostSuccess,
  resetCoverHostHealthForTests,
} from '@/online-books/coverHostHealth';
import {
  fetchCoverForBook,
  resetCoverLookupStateForTests,
} from '@/online-books/openlibrary/api';

describe('coverHostHealth and fetchCoverForBook resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCoverHostHealthForTests();
    resetCoverLookupStateForTests();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete (window as unknown as Record<string, unknown>).__TAURI_IS_MOCK__;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete (window as unknown as Record<string, unknown>).__TAURI_IS_MOCK__;
  });

  it('cools down a cover host after consecutive failures and resets on success', () => {
    const url = 'https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg';
    expect(isCoverHostCoolingDown(url)).toBe(false);

    recordCoverHostFailure(url);
    recordCoverHostFailure(url);
    expect(isCoverHostCoolingDown(url)).toBe(false);

    recordCoverHostFailure(url);
    expect(isCoverHostCoolingDown(url)).toBe(true);

    recordCoverHostSuccess(url);
    expect(isCoverHostCoolingDown(url)).toBe(false);
  });

  it('coalesces cold Gutenberg host probes in Tauri runtime and blocks spam on 503', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    mockInvoke.mockResolvedValue(false);

    const results = await Promise.all([
      ensureCoverHostReady('https://www.gutenberg.org/cache/epub/64317/pg64317.cover.medium.jpg'),
      ensureCoverHostReady('https://www.gutenberg.org/cache/epub/1342/pg1342.cover.medium.jpg'),
      ensureCoverHostReady('https://www.gutenberg.org/cache/epub/84/pg84.cover.medium.jpg'),
    ]);

    expect(results).toEqual([false, false, false]);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith('probe_cover_host', {
      url: 'https://www.gutenberg.org/cache/epub/64317/pg64317.cover.medium.jpg',
    });
    expect(isCoverHostCoolingDown('https://www.gutenberg.org/cache/epub/345/pg345.cover.medium.jpg')).toBe(true);
  });

  it('stops Google Books 429 bursts at a single serialized request and shares backoff across callers', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('openlibrary.org/search.json')) {
          return { ok: true, status: 200, json: async () => ({ docs: [] }) } as Response;
        }
        if (url.includes('googleapis.com/books/v1/volumes')) {
          return { ok: false, status: 429, json: async () => ({}) } as Response;
        }
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }),
    );

    const results = await Promise.all([
      fetchCoverForBook('Pride and Prejudice', 'Jane Austen'),
      fetchCoverForBook('Frankenstein', 'Mary Shelley'),
      fetchCoverForBook('Dracula', 'Bram Stoker'),
      fetchCoverForBook('Moby-Dick', 'Herman Melville'),
      fetchCoverForBook('The Great Gatsby', 'F. Scott Fitzgerald'),
      fetchCoverForBook('Jane Eyre', 'Charlotte Bronte'),
    ]);

    expect(results).toEqual([null, null, null, null, null, null]);
    const googleCalls = requestedUrls.filter((u) => u.includes('googleapis.com/books/v1/volumes'));
    expect(googleCalls).toHaveLength(1);
  });

  it('deduplicates identical concurrent fetchCoverForBook requests and prefers OpenLibrary first', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('openlibrary.org/search.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ docs: [{ cover_i: 12345 }] }),
          } as Response;
        }
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }),
    );

    const [a, b, c] = await Promise.all([
      fetchCoverForBook('Frankenstein', 'Mary Shelley'),
      fetchCoverForBook('Frankenstein', 'Mary Shelley'),
      fetchCoverForBook('Frankenstein', 'Mary Shelley'),
    ]);

    expect(a).toBe('https://covers.openlibrary.org/b/id/12345-L.jpg');
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls.some((u) => u.includes('googleapis.com'))).toBe(false);
  });

  it('routes cover lookup to the backend command when running in real Tauri runtime', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    mockInvoke.mockResolvedValue('https://covers.openlibrary.org/b/id/999-L.jpg');

    const result = await fetchCoverForBook('Moby-Dick', 'Herman Melville');
    expect(result).toBe('https://covers.openlibrary.org/b/id/999-L.jpg');
    expect(mockInvoke).toHaveBeenCalledWith('lookup_book_cover_url', {
      title: 'Moby-Dick',
      author: 'Herman Melville',
    });
  });
});
