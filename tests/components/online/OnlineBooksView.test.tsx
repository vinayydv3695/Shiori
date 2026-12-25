import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useOnlineDownloadStore } from '@/store/onlineDownloadStore';
import { useOnlineSearchStore } from '@/store/onlineSearchStore';

const { sourceDownloadBook, importBooks, startSourceDownload, book, search, searchWarnings, solveCfChallenge, toastError } = vi.hoisted(() => ({
  sourceDownloadBook: vi.fn(),
  importBooks: vi.fn(),
  startSourceDownload: vi.fn(),
  search: vi.fn(),
  searchWarnings: [] as any[],
  solveCfChallenge: vi.fn(),
  toastError: vi.fn(),
  book: { id: 'libgen-record-7', source: 'libgen', title: 'Test Book', author: 'A. Writer', downloadUrl: 'libgen-record-7', mirrors: [], format: 'epub' },
}));

const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => platform.mobile }));
vi.mock('@/hooks/useGlobalSearch', () => ({ useGlobalSearch: () => ({ results: [book], search, loading: false, error: null, hasMore: false, sourceWarnings: searchWarnings }) }));
vi.mock('@/store/sourceStore', () => ({ useSourceStore: (selector: (state: any) => any) => selector({ sources: [{ id: 'libgen', name: 'LibGen', kind: 'books', enabled: true, implemented: true }] }) }));
vi.mock('@/store/toastStore', () => ({
  useToast: () => ({ success: vi.fn(), error: toastError }),
  useToastStore: { getState: () => ({ addToast: vi.fn() }) },
}));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: { getState: () => ({ loadInitialBooks: vi.fn() }) } }));
vi.mock('@/online-books/libgen/importer', () => ({ downloadAndImportLibgen: vi.fn() }));
vi.mock('@/online-books/gutenberg/importer', () => ({ downloadAndImportGutenberg: vi.fn() }));
vi.mock('@/online-books/annas-archive/importer', () => ({ downloadAndImportAnnas: vi.fn() }));
vi.mock('@/hooks/useBookOpen', () => ({ useBookOpen: vi.fn() }));
vi.mock('react-intersection-observer', () => ({ useInView: () => ({ ref: vi.fn(), inView: false }) }));
vi.mock('@/components/online/OnlineSearchHeader', () => ({ OnlineSearchHeader: () => null }));
vi.mock('@/components/online/OnlineBooksDashboard', () => ({ OnlineBooksDashboard: () => null }));
vi.mock('@/components/online/ModernBookCard', () => ({ ModernBookCard: ({ onClick }: any) => <button onClick={onClick}>Open result</button> }));
vi.mock('@/components/online/SkeletonLoaders', () => ({ SkeletonGrid: () => null }));
vi.mock('@/components/online/AdvancedOnlineSearchDialog', () => ({ AdvancedOnlineSearchDialog: () => null }));
vi.mock('@/components/online/DownloadQueuePanel', () => ({ DownloadsButton: () => null }));
vi.mock('@/components/online/OnlineBookSidePanel', () => ({ OnlineBookSidePanel: ({ book: preview, onDownload }: any) => <button onClick={onDownload}>{preview.downloadMode === 'serialEpub' ? 'All chapters → EPUB' : 'Download book'}</button> }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/lib/tauri', () => ({ api: { sourceDownloadBook, importBooks, startSourceDownload }, get isAndroid() { return platform.mobile } }));
vi.mock('@/cloudflare', () => ({ solveCfChallenge }));

import { OnlineBooksView } from '@/components/online/OnlineBooksView';

async function renderSearchResults() {
  vi.useFakeTimers();
  try {
    render(<OnlineBooksView />);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  } finally {
    vi.useRealTimers();
  }
}

describe('OnlineBooksView LibGen download routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platform.mobile = false;
    searchWarnings.splice(0);
    useOnlineDownloadStore.setState({ downloads: {} });
    useOnlineSearchStore.getState().setQuery('online-books', 'Test Book');
    Object.assign(book, { id: 'https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef', source: 'libgen', title: 'Test Book', author: 'A. Writer', downloadUrl: 'https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef', contentId: '0123456789abcdef0123456789abcdef', sourceContentId: '0123456789abcdef0123456789abcdef', mirrors: [], format: 'epub', downloadMode: undefined });
    sourceDownloadBook.mockResolvedValue('/tmp/Test Book.epub');
    importBooks.mockRejectedValue(new Error('Import rejected the file.'));
    startSourceDownload.mockResolvedValue({ jobId: 'job-1', sourceId: 'royalroad', contentId: 'fiction-42', title: 'Test Serial', status: 'queued', completedUnits: 0, totalUnits: null, unit: 'chapters', reason: null });
  });

  it('starts a visible queue item, invokes the validated LibGen download and import, and keeps failures visible', async () => {
    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download book' }));
    expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.status).toBe('resolving');

    await waitFor(() => expect(sourceDownloadBook).toHaveBeenCalledWith('libgen', '0123456789abcdef0123456789abcdef', 'Test Book'));
    await waitFor(() => expect(importBooks).toHaveBeenCalledWith(['/tmp/Test Book.epub']));
    expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.status).toBe('error');
    expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.error).toContain('Import rejected');
  });

  it('stays importing until the library import finishes', async () => {
    let rejectImport!: (reason: Error) => void;
    importBooks.mockImplementation(() => new Promise((_resolve, reject) => { rejectImport = reject; }));
    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download book' }));
    await waitFor(() => expect(importBooks).toHaveBeenCalledWith(['/tmp/Test Book.epub']));
    expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.status).toBe('importing');
    rejectImport(new Error('Library import failed.'));
    await waitFor(() => expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.status).toBe('error'));
  });

  it.each([false, true])('ignores a second LibGen click while resolving (mobile %s)', async mobile => {
    platform.mobile = mobile;
    sourceDownloadBook.mockResolvedValue('/tmp/Test Book.epub');
    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    const button = screen.getByRole('button', { name: 'Download book' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(sourceDownloadBook).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(importBooks).toHaveBeenCalledTimes(1));
  });

  it('queues a Royal Road EPUB job immediately using its source content ID', async () => {
    Object.assign(book, { id: 'fiction-42', source: 'royalroad', title: 'Test Serial', author: 'Writer', downloadUrl: 'fiction-42', sourceContentId: 'fiction-42', contentId: 'fiction-42', downloadMode: 'serialEpub' });
    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    fireEvent.click(screen.getByRole('button', { name: 'All chapters → EPUB' }));
    expect(useOnlineDownloadStore.getState().downloads['royalroad:fiction-42']?.status).toBe('queued');
    await waitFor(() => expect(startSourceDownload).toHaveBeenCalledWith({ kind: 'serialEpub', sourceId: 'royalroad', contentId: 'fiction-42' }));
    await waitFor(() => expect(useOnlineDownloadStore.getState().downloads['job-1']).toMatchObject({
      status: 'queued', jobType: 'serialEpub', sourceId: 'royalroad', contentId: 'fiction-42', unit: 'chapters',
    }));
    expect(sourceDownloadBook).not.toHaveBeenCalled();
  });

  it('ignores a second serial EPUB click while its pending job uses a temporary queue key', async () => {
    Object.assign(book, { id: 'fiction-42', source: 'royalroad', title: 'Test Serial', author: 'Writer', downloadUrl: 'fiction-42', sourceContentId: 'fiction-42', contentId: 'fiction-42', downloadMode: 'serialEpub' });
    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    const button = screen.getByRole('button', { name: 'All chapters → EPUB' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(startSourceDownload).toHaveBeenCalledTimes(1);
  });

  it('offers visible Royal Road verification and retries search without hiding combined results', async () => {
    searchWarnings.push({ sourceId: 'royalroad', message: 'Verification is required to search Royal Road: 403 Cloudflare challenge required', verificationUrl: 'https://www.royalroad.com' });
    solveCfChallenge.mockResolvedValue({ success: true, host: 'royalroad.com', cookieCount: 1, userAgent: 'test', message: 'Verified' });
    await renderSearchResults();
    expect(await screen.findByRole('button', { name: 'Open result' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Verify and retry' }));
    await waitFor(() => expect(solveCfChallenge).toHaveBeenCalledWith('https://www.royalroad.com', 'visible'));
    expect(search).toHaveBeenCalledWith('Test Book', 1, {}, 'all');
  });

  it('extracts structured Tauri ShioriError userMessage instead of [object Object] on LibGen download failure', async () => {
    sourceDownloadBook.mockRejectedValueOnce({
      kind: 'unknown',
      message: 'LibGen download resolution failed: Validation error: Untrusted LibGen download URL',
      userMessage: 'LibGen download resolution failed: Verification may be required.',
      suggestions: [],
      technicalDetails: 'Other("LibGen download resolution failed")',
    });

    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Open result' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download book' }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(
      'LibGen Download Failed',
      'LibGen download resolution failed: Verification may be required.',
    ));
    expect(useOnlineDownloadStore.getState().downloads['0123456789abcdef0123456789abcdef']?.error).toBe(
      'LibGen download resolution failed: Verification may be required.',
    );
    expect(toastError.mock.calls[0]?.[1]).not.toBe('[object Object]');
  });

  it('surfaces structured verification failure message instead of [object Object]', async () => {
    searchWarnings.push({ sourceId: 'scribblehub', message: 'Verification is required to search Scribble Hub: Cloudflare blocking', verificationUrl: 'https://www.scribblehub.com' });
    solveCfChallenge.mockRejectedValueOnce({
      kind: 'unknown',
      message: 'CF solve failed: Verification cancelled',
      userMessage: 'Verification cancelled: browser window was closed.',
      suggestions: [],
      technicalDetails: 'Other("cancelled")',
    });

    await renderSearchResults();
    fireEvent.click(await screen.findByRole('button', { name: 'Verify and retry' }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(
      'Verification Failed',
      'Verification cancelled: browser window was closed.',
    ));
  });
});
