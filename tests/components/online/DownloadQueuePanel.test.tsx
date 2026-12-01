import { describe, it, expect, beforeAll, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  DownloadQueuePanel,
  useDownloadQueueUI,
} from '@/components/online/DownloadQueuePanel';
import { useOnlineDownloadStore } from '@/store/onlineDownloadStore';
import type { DownloadProgress } from '@/store/onlineDownloadStore';
import { TooltipProvider } from '@/components/ui/tooltip';
import { solveCfChallenge } from '@/cloudflare';

const { eventHandlers, pauseSourceDownload, resumeSourceDownload, cancelSourceDownload, listSourceDownloads } = vi.hoisted(() => ({
  eventHandlers: new Map<string, (event: { payload: any }) => void>(),
  pauseSourceDownload: vi.fn(), resumeSourceDownload: vi.fn(), cancelSourceDownload: vi.fn(), listSourceDownloads: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, handler: (event: { payload: any }) => void) => {
    eventHandlers.set(name, handler);
    return Promise.resolve(vi.fn());
  }),
}));
vi.mock('@/lib/tauri', () => ({ api: { pauseSourceDownload, resumeSourceDownload, cancelSourceDownload, listSourceDownloads } }));
vi.mock('@/cloudflare', () => ({ solveCfChallenge: vi.fn() }));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  eventHandlers.clear();
  listSourceDownloads.mockResolvedValue([]);
  useOnlineDownloadStore.setState({ downloads: {} });
  useDownloadQueueUI.setState({ open: false, cancelTarget: null });
});

const progress = (overrides: Partial<DownloadProgress> = {}): DownloadProgress => ({
  target_id: 'https://example.com/book.epub',
  status: 'downloading',
  downloaded_bytes: 1_572_864, // 1.5 MB
  total_bytes: 10_485_760, // 10 MB
  ...overrides,
});

describe('onlineDownloadStore.registerDownload', () => {
  it('creates a minimal entry with the title when no progress exists yet', () => {
    useOnlineDownloadStore.getState().registerDownload('https://example.com/a.epub', 'Book A');

    const entry = useOnlineDownloadStore.getState().downloads['https://example.com/a.epub'];
    expect(entry).toBeDefined();
    expect(entry!.title).toBe('Book A');
    expect(entry!.status).toBe('downloading');
    expect(entry!.downloaded_bytes).toBe(0);
    expect(entry!.total_bytes).toBeNull();
  });

  it('merges the title into an existing progress entry without clobbering it', () => {
    const store = useOnlineDownloadStore.getState();
    store.setDownload('https://example.com/a.epub', progress({ downloaded_bytes: 5_242_880 }));

    useOnlineDownloadStore.getState().registerDownload('https://example.com/a.epub', 'Book A');

    const entry = useOnlineDownloadStore.getState().downloads['https://example.com/a.epub'];
    expect(entry!.title).toBe('Book A');
    expect(entry!.status).toBe('downloading');
    expect(entry!.downloaded_bytes).toBe(5_242_880); // untouched
    expect(entry!.total_bytes).toBe(10_485_760); // untouched
  });

  it('keeps separate ids independent', () => {
    const store = useOnlineDownloadStore.getState();
    store.registerDownload('id-1', 'First');
    store.registerDownload('id-2', 'Second');

    const downloads = useOnlineDownloadStore.getState().downloads;
    expect(downloads['id-1'].title).toBe('First');
    expect(downloads['id-2'].title).toBe('Second');
    expect(Object.keys(downloads)).toHaveLength(2);
  });

  it('clearDownload removes the entry', () => {
    const store = useOnlineDownloadStore.getState();
    store.registerDownload('id-1', 'First');
    store.clearDownload('id-1');

    expect(useOnlineDownloadStore.getState().downloads['id-1']).toBeUndefined();
  });
});

// The panel renders AppTooltip wrappers; the app mounts TooltipProvider in
// main.tsx, so tests must provide it too.
const renderPanel = () =>
  render(
    <TooltipProvider delayDuration={0}>
      <DownloadQueuePanel />
    </TooltipProvider>
  );

describe('DownloadQueuePanel', () => {
  it('shows an empty state when nothing is downloading', () => {
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    expect(screen.getByText('Queue is Empty')).toBeInTheDocument();
  });

  it('lists active downloads with title, MB readout and status', () => {
    useOnlineDownloadStore.setState({
      downloads: {
        'https://example.com/a.epub': progress({
          target_id: 'https://example.com/a.epub',
          title: 'Book A',
        }),
        'https://example.com/b.epub': progress({
          target_id: 'https://example.com/b.epub',
          title: 'Book B',
          status: 'completed',
          downloaded_bytes: 10_485_760,
          total_bytes: 10_485_760,
        }),
      },
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    // Titles from the registered title map
    expect(screen.getByText('Book A')).toBeInTheDocument();
    expect(screen.getByText('Book B')).toBeInTheDocument();

    // Status lines
    expect(screen.getByText('Downloading…')).toBeInTheDocument();
    expect(screen.getByText('Added to library')).toBeInTheDocument();

    // MB readouts (1.5 MB / 10.0 MB and 10.0 MB for the completed one)
    expect(screen.getByText('1.5 MB / 10.0 MB')).toBeInTheDocument();
    expect(screen.getByText('10.0 MB')).toBeInTheDocument();

    // Header counts
    expect(screen.getByText('1 active · 2 total')).toBeInTheDocument();
  });

  it('falls back to the target_id when no title was registered', () => {
    useOnlineDownloadStore.setState({
      downloads: {
        'https://example.com/untitled.epub': progress({
          target_id: 'https://example.com/untitled.epub',
        }),
      },
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    expect(screen.getByText('https://example.com/untitled.epub')).toBeInTheDocument();
  });

  it('shows a cancel affordance for pages-unit downloads and routes it to the registered handler', () => {
    const cancel = vi.fn();
    useDownloadQueueUI.getState().setCancelTarget(cancel);
    useOnlineDownloadStore.setState({
      downloads: {
        'chapter-1': progress({
          target_id: 'chapter-1',
          title: 'Manga - Chapter 1',
          unit: 'pages',
          downloaded_bytes: 3,
          total_bytes: 20,
        }),
      },
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));
    expect(cancel).toHaveBeenCalledWith('chapter-1');
  });

  it('does not show a cancel affordance for byte-unit (book) downloads', () => {
    useDownloadQueueUI.getState().setCancelTarget(vi.fn());
    useOnlineDownloadStore.setState({
      downloads: {
        'https://example.com/book.epub': progress({
          target_id: 'https://example.com/book.epub',
          title: 'Some Book',
        }),
      },
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    expect(screen.queryByRole('button', { name: 'Cancel download' })).not.toBeInTheDocument();
  });

  it('renders cancelled rows distinctly with their resume point and clears them like other terminal states', () => {
    useOnlineDownloadStore.setState({
      downloads: {
        'chapter-2': progress({
          target_id: 'chapter-2',
          title: 'Manga - Chapter 2',
          status: 'cancelled',
          unit: 'pages',
          downloaded_bytes: 5,
          total_bytes: 20,
        }),
      },
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(screen.getByText(/Cancelled — download again to resume/)).toBeInTheDocument();
    // Resume point preserved (5 / 20 pages)
    expect(screen.getByText('5 / 20 pages')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss item' }));
    expect(useOnlineDownloadStore.getState().downloads['chapter-2']).toBeUndefined();
  });

  it('routes novel pause, resume, and cancel controls through the backend job API', async () => {
    const job = {
      jobId: 'novel-1', sourceId: 'scribblehub', contentId: 'series-9', title: 'Novel',
      completedUnits: 2, totalUnits: 10, unit: 'chapters' as const, reason: null,
    };
    useOnlineDownloadStore.getState().setSourceDownloadJob({ ...job, status: 'downloading' });
    pauseSourceDownload.mockResolvedValue({ ...job, status: 'paused', reason: 'Paused by user' });
    resumeSourceDownload.mockResolvedValue({ ...job, status: 'queued' });
    cancelSourceDownload.mockResolvedValue({ ...job, status: 'cancelled', reason: 'Cancelled' });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: 'Pause download' }));
    expect(pauseSourceDownload).toHaveBeenCalledWith('novel-1');
    expect(await screen.findByText('Paused by user')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume download' }));
    expect(resumeSourceDownload).toHaveBeenCalledWith('novel-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel download' }));
    expect(cancelSourceDownload).toHaveBeenCalledWith('novel-1');
  });

  it('subscribes before restoring jobs and keeps a newer progress event over a stale list result', async () => {
    let resolveList!: (jobs: any[]) => void;
    listSourceDownloads.mockImplementation(() => new Promise((resolve) => { resolveList = resolve; }));
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();
    expect(eventHandlers.has('online-download-job-progress')).toBe(true);
    const onProgress = eventHandlers.get('online-download-job-progress')!;
    const base = { jobId: 'novel-race', sourceId: 'royalroad', contentId: 'id', title: 'Race', totalUnits: 5, unit: 'chapters', reason: null };
    await waitFor(() => expect(resolveList).toBeTypeOf('function'));
    act(() => onProgress({ payload: { ...base, status: 'downloading', completedUnits: 3 } }));
    await act(async () => { resolveList([{ ...base, status: 'queued', completedUnits: 0 }]); await Promise.resolve(); });
    await waitFor(() => expect(useOnlineDownloadStore.getState().downloads['novel-race']).toMatchObject({ status: 'downloading', downloaded_bytes: 3 }));
  });

  it('uses the existing visible verification flow for a paused challenge and leaves resume to the user', async () => {
    vi.mocked(solveCfChallenge).mockResolvedValue({ success: true, host: 'royalroad.com', cookieCount: 1, userAgent: 'test', message: 'Verified' });
    useOnlineDownloadStore.getState().setSourceDownloadJob({
      jobId: 'verify-1', sourceId: 'royalroad', contentId: 'id', title: 'Needs verification', status: 'paused',
      completedUnits: 1, totalUnits: 4, unit: 'chapters', reason: 'Cloudflare verification required',
      verificationUrl: 'https://www.royalroad.com/fiction/1',
    });
    useDownloadQueueUI.getState().setOpen(true);
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Verify source' }));
    expect(solveCfChallenge).toHaveBeenCalledWith('https://www.royalroad.com/fiction/1', 'visible');
    expect(resumeSourceDownload).not.toHaveBeenCalled();
  });
});
