import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockApi, mockListen, deferredListens } = vi.hoisted(() => {
  const deferredListens: Array<{
    event: string;
    resolve: (fn: () => void) => void;
    unlisten: ReturnType<typeof vi.fn>;
  }> = [];

  const mockListen = vi.fn((event: string) => {
    const unlisten = vi.fn();
    return new Promise<() => void>((resolve) => {
      deferredListens.push({ event, resolve: () => resolve(unlisten), unlisten });
    });
  });

  const mockApi = {
    getBookToc: vi.fn(),
    getAnnotations: vi.fn(),
    getAnnotationCategories: vi.fn(),
    searchInBook: vi.fn(),
    saveFileDialog: vi.fn(),
    writeTextToFile: vi.fn(),
    exportAnnotations: vi.fn(),
  };

  return { mockApi, mockListen, deferredListens };
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: mockListen,
}));

vi.mock('@/lib/tauri', () => ({
  api: mockApi,
  isAndroid: false,
  isTauri: false,
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}));

vi.mock('@/components/reader/SidebarAICopilot', () => ({
  SidebarAICopilot: () => null,
}));
vi.mock('@/components/reader/ChapterVisualCard', () => ({
  ChapterVisualCard: () => null,
}));
vi.mock('@/components/reader/CharacterDirectoryPanel', () => ({
  CharacterDirectoryPanel: () => null,
}));
vi.mock('@/components/reader/ChronologyPOVNavigator', () => ({
  ChronologyPOVNavigator: () => null,
}));
vi.mock('@/components/reader/ReaderSettings', () => ({
  ReaderSettings: () => null,
}));
vi.mock('@/components/reader/ReaderTooltip', () => ({
  ReaderTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { PremiumSidebar } from '@/components/reader/PremiumSidebar';
import { ConversionProgress } from '@/components/reader/ConversionProgress';
import { AnnotationExportDialog } from '@/components/reader/AnnotationExportDialog';
import { useReaderUIStore } from '@/store/premiumReaderStore';
import { useToastStore } from '@/store/toastStore';

describe('Sidebar, ConversionProgress, and AnnotationExportDialog regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deferredListens.length = 0;
    useToastStore.setState({ toasts: [] });
    useReaderUIStore.setState({
      isSidebarOpen: true,
      sidebarTab: 'search',
      pendingSearchQuery: null,
    });
    mockApi.getBookToc.mockResolvedValue([]);
    mockApi.getAnnotations.mockResolvedValue([]);
    mockApi.getAnnotationCategories.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it('PremiumSidebar resolves PDF search results to 1-based page numbers instead of 0-based chapter_index', async () => {
    mockApi.searchInBook.mockResolvedValue([
      {
        chapter_index: 0,
        chapter_title: 'Page 1',
        snippet: '...first page match...',
        location: 'page:1',
        match_count: 1,
      },
      {
        chapter_index: 4,
        chapter_title: 'Page 5',
        snippet: '...fifth page match...',
        location: 'page:5',
        match_count: 2,
      },
    ]);

    const onNavigate = vi.fn();
    render(
      <PremiumSidebar
        bookId={10}
        currentIndex={1}
        format="pdf"
        onNavigate={onNavigate}
      />,
    );

    const input = await screen.findByPlaceholderText('Search in book...');
    fireEvent.change(input, { target: { value: 'match' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByText('Page 1')).toBeInTheDocument();
      expect(screen.getByText('Page 5')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Page 1'));
    expect(onNavigate).toHaveBeenCalledWith(1, 'match', '...first page match...');

    // Re-open sidebar for second click
    act(() => {
      useReaderUIStore.setState({ isSidebarOpen: true, sidebarTab: 'search' });
    });

    fireEvent.click(screen.getByText('Page 5'));
    expect(onNavigate).toHaveBeenCalledWith(5, 'match', '...fifth page match...');
  });

  it('PremiumSidebar exports annotations via api.saveFileDialog + api.writeTextToFile and extracts ShioriError userMessage', async () => {
    useReaderUIStore.setState({ isSidebarOpen: true, sidebarTab: 'highlights' });
    mockApi.getAnnotations.mockResolvedValue([
      {
        id: 1,
        bookId: 10,
        annotationType: 'highlight',
        location: 'chapter_0',
        selectedText: 'Highlighted line',
        color: '#fbbf24',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
    mockApi.saveFileDialog.mockResolvedValue('content://com.android.externalstorage/annotations.md');
    mockApi.writeTextToFile.mockRejectedValueOnce({
      message: 'IO error',
      userMessage: 'Cannot write to chosen URI',
      suggestions: [],
      technicalDetails: 'details',
      kind: 'io',
    });

    render(
      <PremiumSidebar
        bookId={10}
        currentIndex={0}
        format="epub"
        onNavigate={vi.fn()}
      />,
    );

    const exportBtn = await screen.findByLabelText('Export to Markdown');
    await act(async () => {
      fireEvent.click(exportBtn);
    });

    expect(mockApi.saveFileDialog).toHaveBeenCalledWith('shiori-annotations.md');
    expect(mockApi.writeTextToFile).toHaveBeenCalledWith(
      'content://com.android.externalstorage/annotations.md',
      expect.stringContaining('Highlighted line'),
    );

    const toasts = useToastStore.getState().toasts;
    const errorToast = toasts.find((t) => t.variant === 'error');
    expect(errorToast?.description).toBe('Cannot write to chosen URI');
  });

  it('ConversionProgress unlistens async Tauri listeners resolved after unmount without leaking', async () => {
    const { unmount } = render(
      <ConversionProgress visible={true} bookTitle="Sample Book" />,
    );

    expect(deferredListens).toHaveLength(2);
    unmount();

    // Resolve in reverse order after unmount to also cover the race between the two listeners
    await act(async () => {
      deferredListens[1].resolve(deferredListens[1].unlisten);
      deferredListens[0].resolve(deferredListens[0].unlisten);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(deferredListens[0].unlisten).toHaveBeenCalledTimes(1);
    expect(deferredListens[1].unlisten).toHaveBeenCalledTimes(1);
  });

  it('AnnotationExportDialog uses .md for obsidian and .tsv for anki and surfaces ShioriError userMessage', async () => {
    mockApi.exportAnnotations.mockResolvedValue({
      content: JSON.stringify([
        {
          type: 'highlight',
          text: 'Test quote',
          note: 'My note',
          location: 'chapter_0',
          book_title: 'Book',
          book_author: 'Author',
        },
      ]),
      annotation_count: 1,
      format: 'json',
    });
    mockApi.saveFileDialog.mockResolvedValue('/tmp/export-file');
    mockApi.writeTextToFile.mockResolvedValue(undefined);

    render(
      <AnnotationExportDialog open={true} onOpenChange={vi.fn()} bookId={10} />,
    );

    await waitFor(() => {
      expect(mockApi.exportAnnotations).toHaveBeenCalled();
    });

    // Switch to Obsidian Vault -> .md
    fireEvent.click(screen.getByText('Obsidian Vault'));
    await waitFor(() => {
      expect(mockApi.exportAnnotations).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save to File' })).toBeEnabled());
    await act(async () => {
      fireEvent.click(screen.getByText('Save to File'));
    });
    expect(mockApi.saveFileDialog).toHaveBeenCalledWith(expect.stringMatching(/\.md$/));

    // Switch to Anki Flashcards -> .tsv and verify ShioriError userMessage on write failure
    mockApi.writeTextToFile.mockRejectedValueOnce({
      message: 'Permission failure',
      userMessage: 'Storage permission rejected',
      suggestions: [],
      technicalDetails: '',
      kind: 'permission',
    });
    fireEvent.click(screen.getByText('Anki Flashcards'));
    await waitFor(() => {
      expect(mockApi.exportAnnotations).toHaveBeenCalledTimes(3);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save to File' })).toBeEnabled());
    await act(async () => {
      fireEvent.click(screen.getByText('Save to File'));
    });
    expect(mockApi.saveFileDialog).toHaveBeenCalledWith(expect.stringMatching(/\.tsv$/));

    const errorToast = useToastStore.getState().toasts.find((t) => t.title === 'Failed to save');
    expect(errorToast?.description).toBe('Storage permission rejected');
  });
});
