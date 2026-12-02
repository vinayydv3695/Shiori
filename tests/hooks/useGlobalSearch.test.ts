import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useGlobalSearch } from '@/hooks/useGlobalSearch';
import { fetchLibgenBooks } from '@/online-books/libgen/api';
import { fetchGutenbergBooks } from '@/online-books/gutenberg/api';
import { fetchAnnasArchiveBooks } from '@/online-books/annas-archive/api';
import { useSourceStore } from '@/store/sourceStore';

const { searchWithMeta } = vi.hoisted(() => ({ searchWithMeta: vi.fn() }));
vi.mock('@/lib/pluginSources', () => ({ pluginApi: { searchWithMeta } }));

vi.mock('@/online-books/libgen/api', () => ({
  fetchLibgenBooks: vi.fn(),
}));

vi.mock('@/online-books/gutenberg/api', () => ({
  fetchGutenbergBooks: vi.fn(),
}));

vi.mock('@/online-books/annas-archive/api', () => ({
  fetchAnnasArchiveBooks: vi.fn(),
}));

function enableAllSources() {
  useSourceStore.setState({
    sources: useSourceStore.getState().sources.map((s) => ({ ...s, enabled: true })),
  });
}

function resetSourceStore() {
  useSourceStore.setState(useSourceStore.getInitialState());
}

describe('useGlobalSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSourceStore();
    vi.mocked(fetchLibgenBooks).mockResolvedValue({ items: [] });
    vi.mocked(fetchGutenbergBooks).mockResolvedValue({ results: [] });
    vi.mocked(fetchAnnasArchiveBooks).mockResolvedValue({ items: [] });
    searchWithMeta.mockResolvedValue({ items: [] });
  });

  it('does NOT call annas-archive when it is disabled in settings (default) during all-sources search', async () => {
    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 1,
          title: 'Gut Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/1/epub' },
        },
      ],
    });
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({
      items: [{ id: 'l1', title: 'Lib Book', extra: { author: 'Lib Author' } }],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1);
    });

    expect(fetchGutenbergBooks).toHaveBeenCalledTimes(1);
    expect(fetchLibgenBooks).toHaveBeenCalledTimes(1);
    expect(fetchAnnasArchiveBooks).not.toHaveBeenCalled();
    expect(result.current.results.map((r) => r.source)).toEqual(['gutenberg', 'libgen']);
  });

  it('calls all three fetchers with default source filter when annas-archive is enabled in settings', async () => {
    enableAllSources();

    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 1,
          title: 'Gut Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/1/epub' },
        },
      ],
    });
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({
      items: [{ id: 'l1', title: 'Lib Book', extra: { author: 'Lib Author' } }],
    });
    vi.mocked(fetchAnnasArchiveBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'aa-1',
          title: 'AA Book',
          extra: { md5: 'aa-1', detail_url: 'https://annas-archive.org/d/aa-1' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1);
    });

    expect(fetchLibgenBooks).toHaveBeenCalledTimes(1);
    expect(fetchGutenbergBooks).toHaveBeenCalledTimes(1);
    expect(fetchAnnasArchiveBooks).toHaveBeenCalledTimes(1);
    expect(result.current.results.map((r) => r.source)).toEqual(
      expect.arrayContaining(['gutenberg', 'libgen', 'annas-archive'])
    );
  });

  it('skips disabled sources when libgen or gutenberg is turned off in settings', async () => {
    useSourceStore.setState({
      sources: useSourceStore.getState().sources.map((s) =>
        s.id === 'libgen' ? { ...s, enabled: false } : s
      ),
    });

    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 1,
          title: 'Gut Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/1/epub' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1);
    });

    expect(fetchGutenbergBooks).toHaveBeenCalledTimes(1);
    expect(fetchLibgenBooks).not.toHaveBeenCalled();
    expect(fetchAnnasArchiveBooks).not.toHaveBeenCalled();
    expect(result.current.results.map((r) => r.source)).toEqual(['gutenberg']);
  });

  it('normalizes annas-archive items into UnifiedSearchResult with RAW cover', async () => {
    enableAllSources();

    vi.mocked(fetchAnnasArchiveBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'aa-id-1',
          title: 'The Test Book',
          coverUrl: 'https://annas-archive.org/covers/1.jpg',
          extra: {
            md5: 'abc123',
            detail_url: 'https://annas-archive.org/d/abc123',
            author: 'Jane Doe',
            year: '1984',
            language: 'English',
            format: 'EPUB',
            file_size: '2.5MB',
          },
        },
        {
          id: 'aa-id-2',
          title: 'Minimal Book',
          cover_url: 'https://annas-archive.org/covers/2.jpg',
          extra: { md5: 'def456', detail_url: 'https://annas-archive.org/d/def456' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1, undefined, 'annas-archive');
    });

    expect(result.current.results).toHaveLength(2);
    expect(result.current.results[0]).toEqual({
      id: 'abc123',
      source: 'annas-archive',
      title: 'The Test Book',
      author: 'Jane Doe',
      coverUrl: 'https://annas-archive.org/covers/1.jpg',
      format: 'epub',
      year: 1984,
      language: 'English',
      size: '2.5MB',
      downloadUrl: 'https://annas-archive.org/d/abc123',
      mirrors: ['https://annas-archive.org/d/abc123'],
      extra: {
        md5: 'abc123',
        detail_url: 'https://annas-archive.org/d/abc123',
        author: 'Jane Doe',
        year: '1984',
        language: 'English',
        format: 'EPUB',
        file_size: '2.5MB',
      },
    });
    // Missing fields fall back: snake_case cover_url, Unknown author, undefined year/format/size
    expect(result.current.results[1]).toMatchObject({
      id: 'def456',
      source: 'annas-archive',
      title: 'Minimal Book',
      author: 'Unknown',
      coverUrl: 'https://annas-archive.org/covers/2.jpg',
      format: '',
      year: undefined,
      language: undefined,
      size: undefined,
      downloadUrl: 'https://annas-archive.org/d/def456',
      mirrors: ['https://annas-archive.org/d/def456'],
    });
  });

  it('keeps libgen/gutenberg results when the annas-archive fetcher rejects', async () => {
    enableAllSources();

    vi.mocked(fetchAnnasArchiveBooks).mockRejectedValueOnce(new Error('Annas Archive down'));
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'l1',
          title: 'Lib Book',
          extra: { author: 'Lib Author', url: 'http://libgen.li/get/l1' },
        },
      ],
    });
    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 1,
          title: 'Gut Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/1/epub' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1);
    });

    const sources = result.current.results.map((r) => r.source);
    expect(sources).toContain('libgen');
    expect(sources).toContain('gutenberg');
    expect(sources).not.toContain('annas-archive');
    expect(result.current.results.map((r) => r.title)).toEqual(
      expect.arrayContaining(['Lib Book', 'Gut Book'])
    );
    expect(result.current.error).toBeNull();
    expect(result.current.hasMore).toBe(true);
  });

  it('combines results from all three sources and dedupes by id', async () => {
    enableAllSources();

    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 1,
          title: 'Gut Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/1/epub' },
        },
      ],
    });
    // libgen item with id 'shared' (no extra.url, so id falls back to book.id)
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'shared',
          title: 'Lib Book',
          extra: { author: 'Lib Author', format: 'pdf' },
        },
      ],
    });
    // annas item with the SAME id (via md5) plus one unique item
    vi.mocked(fetchAnnasArchiveBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'aa-shared',
          title: 'Dup Book',
          extra: { md5: 'shared', detail_url: 'https://annas-archive.org/d/shared' },
        },
        {
          id: 'aa-2',
          title: 'AA Unique Book',
          extra: { md5: 'unique-md5', detail_url: 'https://annas-archive.org/d/unique' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1);
    });

    const ids = result.current.results.map((r) => r.id);
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(['http://gutendex.com/1/epub', 'shared', 'unique-md5']));
    expect(ids.filter((id) => id === 'shared')).toHaveLength(1);
    expect(result.current.results.map((r) => r.source)).toEqual(
      expect.arrayContaining(['gutenberg', 'libgen', 'annas-archive'])
    );
  });

  it('searches ONLY annas-archive when source filter is set and it is enabled', async () => {
    enableAllSources();

    vi.mocked(fetchAnnasArchiveBooks).mockResolvedValueOnce({
      items: [
        {
          id: 'aa-only',
          title: 'AA Only Book',
          coverUrl: 'https://annas-archive.org/covers/only.jpg',
          extra: { md5: 'aa-md5', detail_url: 'https://annas-archive.org/d/aa' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1, undefined, 'annas-archive');
    });

    expect(fetchAnnasArchiveBooks).toHaveBeenCalledTimes(1);
    expect(fetchLibgenBooks).not.toHaveBeenCalled();
    expect(fetchGutenbergBooks).not.toHaveBeenCalled();
    expect(result.current.results).toHaveLength(1);
    expect(result.current.results[0]).toMatchObject({
      id: 'aa-md5',
      source: 'annas-archive',
      title: 'AA Only Book',
    });
  });

  it('searches ONLY gutenberg when source filter is set', async () => {
    vi.mocked(fetchGutenbergBooks).mockResolvedValueOnce({
      results: [
        {
          id: 7,
          title: 'Gut Only Book',
          authors: [{ name: 'Gut Author' }],
          languages: ['en'],
          formats: { 'application/epub+zip': 'http://gutendex.com/7/epub' },
        },
      ],
    });

    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('test', 1, undefined, 'gutenberg');
    });

    expect(fetchGutenbergBooks).toHaveBeenCalledTimes(1);
    expect(fetchLibgenBooks).not.toHaveBeenCalled();
    expect(fetchAnnasArchiveBooks).not.toHaveBeenCalled();
    expect(result.current.results).toHaveLength(1);
    expect(result.current.results[0]).toMatchObject({
      id: 'http://gutendex.com/7/epub',
      source: 'gutenberg',
      title: 'Gut Only Book',
    });
  });

  it('loads a source-scoped discovery feed for an empty LibGen query', async () => {
    enableAllSources();
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({ items: [] });
    const { result } = renderHook(() => useGlobalSearch());

    await act(async () => {
      await result.current.search('', 1, undefined, 'libgen');
    });

    expect(fetchLibgenBooks).toHaveBeenCalledWith('fiction', 1, 50);
    expect(fetchGutenbergBooks).not.toHaveBeenCalled();
    expect(fetchAnnasArchiveBooks).not.toHaveBeenCalled();
  });

  it('clears a pending source feed and ignores its late response', async () => {
    enableAllSources();
    let resolveRequest!: (value: { items: Array<{ id: string; title: string }> }) => void;
    vi.mocked(fetchLibgenBooks).mockReturnValueOnce(new Promise((resolve) => { resolveRequest = resolve; }));
    const { result } = renderHook(() => useGlobalSearch());

    act(() => { void result.current.search('', 1, undefined, 'libgen'); });
    act(() => { result.current.clear(); });
    await act(async () => { resolveRequest({ items: [{ id: 'late', title: 'Late book' }] }); await Promise.resolve(); });

    expect(result.current.results).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('preserves LibGen content ID separately from its mirror URL', async () => {
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({
      items: [{ id: '0123456789abcdef0123456789abcdef', title: 'LibGen', extra: { url: 'https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef' } }],
    });
    const { result } = renderHook(() => useGlobalSearch());
    await act(async () => result.current.search('LibGen', 1, undefined, 'libgen'));
    expect(result.current.results[0]).toMatchObject({
      id: 'https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef',
      sourceContentId: '0123456789abcdef0123456789abcdef',
      downloadUrl: 'https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef',
    });
  });

  it.each(['royalroad', 'scribblehub'] as const)('searches %s novels as serial EPUB results', async (sourceId) => {
    useSourceStore.setState({ sources: [...useSourceStore.getState().sources, {
      id: sourceId, name: sourceId, kind: 'books', enabled: true, description: '', status: 'active', implemented: true,
    }] });
    searchWithMeta.mockResolvedValueOnce({ items: [{ id: 'serial-42', title: 'Serial', author: 'Writer', extra: { downloadMode: 'serialEpub' } }] });
    const { result } = renderHook(() => useGlobalSearch());
    await act(async () => result.current.search('Serial', 1, undefined, sourceId));
    expect(searchWithMeta).toHaveBeenCalledWith(sourceId, 'Serial', 1, 50);
    expect(result.current.results).toContainEqual(expect.objectContaining({
      id: 'serial-42', sourceContentId: 'serial-42', source: sourceId, downloadMode: 'serialEpub',
    }));
  });

  it('keeps combined results and surfaces a Royal Road verification warning on Cloudflare 403', async () => {
    useSourceStore.setState({ sources: [...useSourceStore.getState().sources, {
      id: 'royalroad', name: 'Royal Road', kind: 'books', enabled: true, description: '', status: 'active',
      implemented: true, website: 'https://www.royalroad.com',
    }] });
    vi.mocked(fetchLibgenBooks).mockResolvedValueOnce({ items: [{ id: 'libgen-md5', title: 'Other source success' }] });
    searchWithMeta.mockRejectedValueOnce(new Error('403 Cloudflare challenge required'));
    const { result } = renderHook(() => useGlobalSearch());
    await act(async () => result.current.search('book'));

    expect(result.current.results.some((item) => item.source === 'libgen')).toBe(true);
    expect(result.current.sourceWarnings).toEqual([{
      sourceId: 'royalroad',
      message: 'Verification is required to search Royal Road: 403 Cloudflare challenge required',
      verificationUrl: 'https://www.royalroad.com',
    }]);
    expect(result.current.error).toBeNull();
  });

  it('surfaces verification warning when Scribble Hub rejects with a structured Tauri ShioriError object', async () => {
    useSourceStore.setState({ sources: [...useSourceStore.getState().sources, {
      id: 'scribblehub', name: 'Scribble Hub', kind: 'books', enabled: true, description: '', status: 'active',
      implemented: true, website: 'https://www.scribblehub.com',
    }] });
    searchWithMeta.mockRejectedValueOnce({
      kind: 'source',
      sourceKind: 'cloudflareChallenge',
      message: 'Cloudflare is blocking this source.',
      userMessage: 'Cloudflare is blocking this source. Use Verify in browser.',
      suggestions: [],
      technicalDetails: 'Source(CloudflareChallenge)',
    });

    const { result } = renderHook(() => useGlobalSearch());
    await act(async () => result.current.search('fantasy', 1, undefined, 'scribblehub'));

    expect(result.current.sourceWarnings).toEqual([{
      sourceId: 'scribblehub',
      message: 'Verification is required to search Scribble Hub: Cloudflare is blocking this source. Use Verify in browser.',
      verificationUrl: 'https://www.scribblehub.com',
    }]);
    expect(result.current.error).toBeNull();
  });

  it('surfaces non-Cloudflare structured errors instead of silent empty results on dedicated serial source tabs', async () => {
    useSourceStore.setState({ sources: [...useSourceStore.getState().sources, {
      id: 'royalroad', name: 'Royal Road', kind: 'books', enabled: true, description: '', status: 'active',
      implemented: true, website: 'https://www.royalroad.com',
    }] });
    searchWithMeta.mockRejectedValueOnce({
      kind: 'source',
      sourceKind: 'accessDenied',
      message: 'The source denied access to this content.',
      userMessage: 'The source denied access to this content.',
      suggestions: [],
      technicalDetails: 'Source(AccessDenied)',
    });

    const { result } = renderHook(() => useGlobalSearch());
    await act(async () => result.current.search('fantasy', 1, undefined, 'royalroad'));

    expect(result.current.error).toBe('The source denied access to this content.');
    expect(result.current.sourceWarnings).toEqual([]);
  });
});
