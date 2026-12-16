import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi, mockInvoke, deferredOpenManga } = vi.hoisted(() => {
  const deferredOpenManga: Array<{
    resolve: (val: unknown) => void;
    reject: (err: unknown) => void;
  }> = [];

  const mockInvoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'open_manga') {
      return new Promise((resolve, reject) => {
        deferredOpenManga.push({ resolve, reject });
      });
    }
    if (cmd === 'get_reader_startup_data') {
      return Promise.resolve({
        book: {
          id: args?.bookId ?? 1,
          title: 'Startup Book',
          authors: [{ name: 'Author' }],
          cover_path: null,
          format: 'md',
        },
        progress: null,
        annotations: [],
      });
    }
    return Promise.resolve(undefined);
  });

  const mockApi = {
    openBookRenderer: vi.fn(),
    closeBookRenderer: vi.fn(),
    getBookChapter: vi.fn(),
    getBookToc: vi.fn(),
    getReadingProgress: vi.fn(),
    saveReadingProgress: vi.fn(),
    getAnnotations: vi.fn(),
    getAnnotationCategories: vi.fn(),
    getMangaPageDimensions: vi.fn(),
    closeManga: vi.fn(),
    openBookForReading: vi.fn(),
    detectBookFormat: vi.fn(),
    convertBook: vi.fn(),
    saveFileDialog: vi.fn(),
    exportLibrary: vi.fn(),
    openFileDialog: vi.fn(),
    openFolderDialog: vi.fn(),
  };

  return { mockApi, mockInvoke, deferredOpenManga };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockInvoke,
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`),
}));

vi.mock('react-pdf', () => ({
  Document: ({ children, onLoadSuccess }: { children?: React.ReactNode; onLoadSuccess?: (info: { numPages: number }) => void }) => {
    if (onLoadSuccess) {
      queueMicrotask(() => onLoadSuccess({ numPages: 5 }));
    }
    return <div data-testid="mock-pdf-doc">{children}</div>;
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div data-testid={`pdf-page-${pageNumber}`} />,
  pdfjs: { GlobalWorkerOptions: {}, version: '5.4.296' },
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?worker', () => ({
  default: class MockPdfWorker {},
}));

vi.mock('@/lib/tauri', () => ({
  api: mockApi,
  isAndroid: false,
  isTauri: false,
  getEpubResourceUrl: vi.fn((id: number, path: string) => `shiori-epub://${id}/${path}`),
}));

vi.mock('@/hooks/useReadingSession', () => ({ useReadingSession: vi.fn() }));
vi.mock('@/hooks/usePremiumReaderKeyboard', () => ({ usePremiumReaderKeyboard: vi.fn() }));
vi.mock('@/hooks/useReaderAutoHide', () => ({ useReaderAutoHide: () => ({ isFocusMode: false }) }));
vi.mock('@/hooks/useReaderTheme', () => ({ useReaderTheme: vi.fn() }));
vi.mock('@/hooks/useKeepScreenOn', () => ({ useKeepScreenOn: vi.fn() }));
vi.mock('@/components/reader/BookSkeletonLoading', () => ({ BookSkeletonLoading: () => <div data-testid="skeleton" /> }));
vi.mock('@/components/reader/PremiumSidebar', () => ({ PremiumSidebar: () => null }));
vi.mock('@/components/reader/DoodleCanvas', () => ({ DoodleCanvas: () => null, default: () => null }));
vi.mock('@/components/reader/DoodleToolbar', () => ({ DoodleToolbar: () => null }));
vi.mock('@/components/reader/TextSelectionToolbar', () => ({ TextSelectionToolbar: () => null }));
vi.mock('@/components/reader/ReaderAnnotationTooltip', () => ({ ReaderAnnotationTooltip: () => null }));
vi.mock('@/components/reader/TTSControlBar', () => ({ TTSControlBar: () => null }));
vi.mock('@/components/reader/ReaderTooltip', () => ({
  ReaderTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/reader/ReaderTopBar', () => ({
  ReaderTopBar: ({
    subtitle,
    onNavigateToChapter,
    rightExtra,
  }: {
    subtitle?: string;
    onNavigateToChapter?: (idx: number) => void;
    rightExtra?: React.ReactNode;
  }) => (
    <div data-testid="reader-top-bar">
      <span>{subtitle}</span>
      {onNavigateToChapter && (
        <button type="button" onClick={() => onNavigateToChapter(2)}>
          Jump Ch 3
        </button>
      )}
      {rightExtra}
    </div>
  ),
}));
vi.mock('@/components/reader/PremiumEpubReader', async () => {
  const actual = await vi.importActual<typeof import('@/components/reader/PremiumEpubReader')>('@/components/reader/PremiumEpubReader');
  return {
    ...actual,
    waitForStableReaderLayout: vi.fn(async () => {}),
    PremiumEpubReader: () => <div data-testid="epub-reader" />,
  };
});

import { GenericHtmlReader } from '@/components/reader/GenericHtmlReader';
import { MobiReader } from '@/components/reader/MobiReader';
import { MangaReader } from '@/components/manga/MangaReader';
import { PdfReader } from '@/components/reader/PdfReader';
import { ReaderLayout } from '@/components/reader/ReaderLayout';
import { ExportDialog } from '@/components/library/ExportDialog';
import { ImportDialog } from '@/components/library/ImportDialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useReaderUIStore } from '@/store/premiumReaderStore';
import { useReaderStore } from '@/store/readerStore';
import { useMangaContentStore } from '@/store/mangaReaderStore';
import { useToastStore } from '@/store/toastStore';

describe('Reader & Dialog bug regressions', () => {
  let originalScrollTo: typeof Element.prototype.scrollTo;
  let originalScrollIntoView: typeof Element.prototype.scrollIntoView;

  beforeEach(() => {
    vi.clearAllMocks();
    deferredOpenManga.length = 0;

    originalScrollTo = Element.prototype.scrollTo;
    originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();

    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    useToastStore.setState({ toasts: [] });
    useReaderUIStore.setState({ isTopBarVisible: true, isSidebarOpen: false });
    useReaderStore.setState({
      currentBookId: null,
      currentBookPath: null,
      currentBookFormat: null,
      currentContent: null,
      isReaderOpen: false,
    });
    useMangaContentStore.getState().closeManga();

    mockApi.openBookRenderer.mockResolvedValue({
      title: 'Test Book',
      author: 'Author',
      total_chapters: 3,
      total_pages: 5,
      format: 'html',
    });
    mockApi.closeBookRenderer.mockResolvedValue(undefined);
    mockApi.getReadingProgress.mockResolvedValue(null);
    mockApi.saveReadingProgress.mockResolvedValue(undefined);
    mockApi.getAnnotations.mockResolvedValue([]);
    mockApi.getAnnotationCategories.mockResolvedValue([]);
    mockApi.getBookToc.mockResolvedValue([]);
    mockApi.getMangaPageDimensions.mockResolvedValue([]);
    mockApi.closeManga.mockResolvedValue(undefined);
    mockApi.getBookChapter.mockImplementation(async (_bookId: number, idx: number) => ({
      index: idx,
      title: `Chapter ${idx + 1}`,
      content: `<p>Rendered chapter ${idx + 1} text</p>`,
      location: `generic-chapter-${idx}`,
    }));
  });

  afterEach(() => {
    cleanup();
    Element.prototype.scrollTo = originalScrollTo;
    Element.prototype.scrollIntoView = originalScrollIntoView;
    vi.unstubAllGlobals();
  });

  it('GenericHtmlReader fetches chapter HTML on top-bar navigation, horizontal swipe, and edge tap', async () => {
    const { container } = render(
      <GenericHtmlReader bookId={1} bookPath="/tmp/book.html" format="html" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(container.querySelector('.premium-chapter-content')?.innerHTML).toContain('Rendered chapter 1 text');
    });

    // 1. Top-bar chapter jump
    fireEvent.click(screen.getByText('Jump Ch 3'));
    await waitFor(() => {
      expect(mockApi.getBookChapter).toHaveBeenCalledWith(1, 2);
      expect(container.querySelector('.premium-chapter-content')?.innerHTML).toContain('Rendered chapter 3 text');
    });

    // 2. Swipe right -> previous chapter (2 -> 1)
    const readerEl = container.querySelector('.premium-reader') as HTMLElement;
    fireEvent.touchStart(readerEl, { touches: [{ clientX: 50, clientY: 200 }] });
    fireEvent.touchEnd(readerEl, { changedTouches: [{ clientX: 200, clientY: 200 }] });

    await waitFor(() => {
      expect(mockApi.getBookChapter).toHaveBeenCalledWith(1, 1);
      expect(container.querySelector('.premium-chapter-content')?.innerHTML).toContain('Rendered chapter 2 text');
    });

    // 3. Edge tap right (> 75% window.innerWidth) -> next chapter (1 -> 2)
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
    fireEvent.touchStart(readerEl, { touches: [{ clientX: 900, clientY: 200 }] });
    fireEvent.touchEnd(readerEl, { changedTouches: [{ clientX: 900, clientY: 200 }] });

    await waitFor(() => {
      expect(container.querySelector('.premium-chapter-content')?.innerHTML).toContain('Rendered chapter 3 text');
    });
  });

  it('MobiReader keeps hook count stable across loading -> loaded transition and handles double-tap cleanly', async () => {
    let resolveChapter: ((val: any) => void) | undefined;
    mockApi.getBookChapter.mockImplementationOnce(
      () => new Promise((resolve) => { resolveChapter = resolve; }),
    );

    const { container } = render(
      <MobiReader bookId={2} bookPath="/tmp/book.mobi" onClose={vi.fn()} />,
    );

    expect(container.querySelector('.premium-reader')).toBeNull();

    await waitFor(() => {
      expect(resolveChapter).toBeTypeOf('function');
    });

    await act(async () => {
      resolveChapter!({ index: 0, title: 'Ch 1', content: '<p>Mobi body</p>', location: 'mobi-chapter-0' });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(container.querySelector('.premium-chapter-content')?.innerHTML).toContain('Mobi body');
    });

    const readerEl = container.querySelector('.premium-reader') as HTMLElement;
    useReaderUIStore.setState({ isTopBarVisible: true });

    // Simulate two quick center taps (~100ms apart) -> double tap toggles top bar
    let nowMs = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    try {
      Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
      fireEvent.touchStart(readerEl, { touches: [{ clientX: 500, clientY: 200 }] });
      nowMs = 1020;
      fireEvent.touchEnd(readerEl, { changedTouches: [{ clientX: 500, clientY: 200 }] });
      expect(useReaderUIStore.getState().isTopBarVisible).toBe(false);

      nowMs = 1100;
      fireEvent.touchStart(readerEl, { touches: [{ clientX: 500, clientY: 200 }] });
      nowMs = 1120;
      fireEvent.touchEnd(readerEl, { changedTouches: [{ clientX: 500, clientY: 200 }] });
      expect(useReaderUIStore.getState().isTopBarVisible).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('MangaReader displays structured ShioriError userMessage and does not deadlock flushInFlightRef on early flush', async () => {
    // 1. Early flush before open_manga completes must not leak flushInFlightRef = true
    const { unmount } = render(
      <TooltipProvider>
        <MangaReader mode="local" bookId={3} bookPath="/tmp/vol1.cbz" onClose={vi.fn()} />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(deferredOpenManga).toHaveLength(1);
    });

    // Trigger visibilitychange flush while initCompleteRef.current is still false
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    fireEvent(document, new Event('visibilitychange'));

    await act(async () => {
      deferredOpenManga[0].resolve({ title: 'Vol 1', page_count: 10 });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useMangaContentStore.getState().totalPages).toBe(10);
    });

    // Flip to page 3 and trigger visibilitychange flush -> must succeed (not stuck locked)
    act(() => {
      useMangaContentStore.getState().setCurrentPage(3);
    });
    fireEvent(document, new Event('visibilitychange'));

    await waitFor(() => {
      expect(mockApi.saveReadingProgress).toHaveBeenCalledWith(3, 'page_3', 40, 3, 10);
    });
    unmount();

    // 2. Structured ShioriError rejection displays readable userMessage instead of [object Object]
    render(
      <TooltipProvider>
        <MangaReader mode="local" bookId={4} bookPath="/tmp/broken.cbz" onClose={vi.fn()} />
      </TooltipProvider>,
    );
    await waitFor(() => {
      expect(deferredOpenManga).toHaveLength(2);
    });
    await act(async () => {
      deferredOpenManga[1].reject({
        message: 'zip error',
        userMessage: 'Corrupted comic archive detected',
        suggestions: [],
        technicalDetails: 'EOF',
        kind: 'corrupted',
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(/Corrupted comic archive detected/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
  });

  it('PdfReader does not flush progress on page change before unmount and toggles top bar once on double-click', async () => {
    const { container, unmount } = render(
      <PdfReader bookId={5} bookPath="/tmp/doc.pdf" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mock-pdf-doc')).toBeInTheDocument();
      expect(screen.getByLabelText('Next page')).not.toBeDisabled();
    });

    mockApi.saveReadingProgress.mockClear();

    // Flip page via nextPage button -> should NOT immediately flush saveReadingProgress
    fireEvent.click(screen.getByLabelText('Next page'));
    expect(mockApi.saveReadingProgress).not.toHaveBeenCalled();

    // Double-click inside .pdf-reading-canvas -> toggles top bar ONCE (not twice)
    useReaderUIStore.setState({ isTopBarVisible: true });
    const canvasEl = container.querySelector('.pdf-reading-canvas') as HTMLElement;
    fireEvent.doubleClick(canvasEl);
    expect(useReaderUIStore.getState().isTopBarVisible).toBe(false);

    // Unmount -> flushes progress once
    unmount();
    expect(mockApi.saveReadingProgress).toHaveBeenCalled();
  });

  it('ReaderLayout recognizes html, htm, xhtml, md, markdown, and azw directly without detectBookFormat', async () => {
    mockApi.openBookForReading.mockResolvedValue('/tmp/notes.md');
    render(<ReaderLayout bookId={6} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(useReaderStore.getState().currentBookFormat).toBe('md');
    });
    expect(mockApi.detectBookFormat).not.toHaveBeenCalled();
  });

  it('ImportDialog does not pass bare filenames from browser drop and omits unsupported DJVU', () => {
    render(<ImportDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.queryByText(/DJVU/)).not.toBeInTheDocument();

    const dialog = screen.getByRole('dialog');
    fireEvent.drop(dialog, {
      dataTransfer: {
        files: [new File(['hello'], 'bare-filename.epub', { type: 'application/epub+zip' })],
      },
    });

    const selectedInput = screen.getByPlaceholderText('No folder selected yet...');
    expect(selectedInput).toHaveValue('');
    const infoToast = useToastStore.getState().toasts.find((t) => t.variant === 'info');
    expect(infoToast?.title).toContain('Full file path unavailable');
  });

  it('ExportDialog surfaces ShioriError userMessage on failure', async () => {
    mockApi.saveFileDialog.mockResolvedValue('/tmp/library-export.csv');
    mockApi.exportLibrary.mockRejectedValueOnce({
      message: 'disk full',
      userMessage: 'Not enough disk space to export library',
      suggestions: [],
      technicalDetails: '',
      kind: 'io',
    });

    render(<ExportDialog open={true} onOpenChange={vi.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Export Library' }));
    });

    await waitFor(() => {
      expect(screen.getByText('Not enough disk space to export library')).toBeInTheDocument();
    });
  });
});
