import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { capturedDocumentProps, MockPDFDataRangeTransport, mockApi } = vi.hoisted(() => {
  const capturedDocumentProps: Array<{
    file: unknown;
    options?: unknown;
  }> = [];

  class MockPDFDataRangeTransport {
    length: number;
    initialData: Uint8Array | null;
    progressiveDone: boolean;
    onDataRange = vi.fn();
    abort = vi.fn();

    constructor(length: number, initialData: Uint8Array | null, progressiveDone = false) {
      this.length = length;
      this.initialData = initialData;
      this.progressiveDone = progressiveDone;
    }
  }

  const mockApi = {
    openBookRenderer: vi.fn(),
    closeBookRenderer: vi.fn(),
    getAnnotations: vi.fn(),
    getReadingProgress: vi.fn(),
    getPdfFileSize: vi.fn(),
    readPdfRange: vi.fn(),
    saveReadingProgress: vi.fn(),
  };

  return { capturedDocumentProps, MockPDFDataRangeTransport, mockApi };
});

vi.mock('react-pdf', () => ({
  Document: ({
    file,
    options,
    children,
  }: {
    file: unknown;
    options?: unknown;
    children?: React.ReactNode;
  }) => {
    capturedDocumentProps.push({ file, options });
    return <div data-testid="mock-pdf-doc">{children}</div>;
  },
  Page: () => null,
  pdfjs: {
    GlobalWorkerOptions: {},
    version: '5.4.296',
    PDFDataRangeTransport: MockPDFDataRangeTransport,
  },
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?worker', () => ({
  default: class MockPdfWorker {},
}));

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`),
}));

vi.mock('@/lib/tauri', () => ({
  api: mockApi,
  isAndroid: false,
}));

vi.mock('@/hooks/useReadingSession', () => ({ useReadingSession: vi.fn() }));
vi.mock('@/hooks/usePremiumReaderKeyboard', () => ({ usePremiumReaderKeyboard: vi.fn() }));
vi.mock('@/hooks/useReaderAutoHide', () => ({
  useReaderAutoHide: () => ({ isFocusMode: false }),
}));
vi.mock('@/hooks/useReaderTheme', () => ({ useReaderTheme: vi.fn() }));
vi.mock('@/components/reader/ReaderTopBar', () => ({ ReaderTopBar: () => null }));
vi.mock('@/components/reader/BookSkeletonLoading', () => ({ BookSkeletonLoading: () => null }));
vi.mock('@/components/reader/PremiumSidebar', () => ({ PremiumSidebar: () => null }));
vi.mock('@/components/reader/DoodleCanvas', () => ({ DoodleCanvas: () => null }));
vi.mock('@/components/reader/DoodleToolbar', () => ({ DoodleToolbar: () => null }));
vi.mock('@/components/reader/TextSelectionToolbar', () => ({ TextSelectionToolbar: () => null }));
vi.mock('@/components/reader/ReaderAnnotationTooltip', () => ({ ReaderAnnotationTooltip: () => null }));
vi.mock('@/components/reader/ReaderTooltip', () => ({
  ReaderTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { PdfReader } from '@/components/reader/PdfReader';

describe('PdfReader IPC loading', () => {
  beforeEach(() => {
    capturedDocumentProps.length = 0;
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    mockApi.openBookRenderer.mockResolvedValue({
      title: 'Test PDF',
      total_chapters: 1,
      total_pages: 1,
      format: 'pdf',
    });
    mockApi.closeBookRenderer.mockResolvedValue(undefined);
    mockApi.getAnnotations.mockResolvedValue([]);
    mockApi.getReadingProgress.mockResolvedValue(null);
    mockApi.saveReadingProgress.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete (window as unknown as Record<string, unknown>).__TAURI_IS_MOCK__;
  });

  it('loads PDFs <= 16 MiB via binary IPC data instead of asset:// URLs in Tauri', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    mockApi.getPdfFileSize.mockResolvedValue(1_196_136);
    mockApi.readPdfRange.mockResolvedValue(pdfBytes);

    render(
      <PdfReader
        bookId={42}
        bookPath="/home/zura/.local/share/io.github.vinayydv3695.shiori/Library/Minor previous years (1).pdf"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(capturedDocumentProps.length).toBeGreaterThan(0);
    });

    expect(mockApi.getPdfFileSize).toHaveBeenCalledWith(42);
    expect(mockApi.readPdfRange).toHaveBeenCalledWith(42, 0, 1_196_136);
    const last = capturedDocumentProps[capturedDocumentProps.length - 1];
    expect(last.file).toEqual({ data: pdfBytes });
    expect(last.options).toBeUndefined();
  });

  it('uses streamed PDFDataRangeTransport with disableStream for PDFs > 16 MiB', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const bigSize = 24 * 1024 * 1024;
    const chunkBytes = new Uint8Array([1, 2, 3, 4]);
    mockApi.getPdfFileSize.mockResolvedValue(bigSize);
    mockApi.readPdfRange.mockResolvedValue(chunkBytes);

    render(
      <PdfReader
        bookId={7}
        bookPath="/home/zura/Books/big.pdf"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(capturedDocumentProps.length).toBeGreaterThan(0);
    });

    const last = capturedDocumentProps[capturedDocumentProps.length - 1];
    const source = last.file as { range: MockPDFDataRangeTransport & { requestDataRange: (b: number, e: number) => void } };
    expect(source.range).toBeInstanceOf(MockPDFDataRangeTransport);
    expect(source.range.length).toBe(bigSize);
    expect(last.options).toEqual({
      disableStream: true,
      disableRange: false,
      rangeChunkSize: 512 * 1024,
    });

    await act(async () => {
      source.range.requestDataRange(1024, 2048);
    });
    expect(mockApi.readPdfRange).toHaveBeenCalledWith(7, 1024, 1024);
    expect(source.range.onDataRange).toHaveBeenCalledWith(1024, chunkBytes);
  });

  it('falls back to convertFileSrc when not running inside real Tauri IPC', async () => {
    render(
      <PdfReader
        bookId={9}
        bookPath="/home/zura/Books/web.pdf"
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(capturedDocumentProps.length).toBeGreaterThan(0);
    });

    expect(mockApi.getPdfFileSize).not.toHaveBeenCalled();
    const last = capturedDocumentProps[capturedDocumentProps.length - 1];
    expect(last.file).toBe('asset://localhost/%2Fhome%2Fzura%2FBooks%2Fweb.pdf');
  });
});
