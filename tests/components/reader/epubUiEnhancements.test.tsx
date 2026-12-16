import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useReaderUIStore, useReadingSettings } from '@/store/premiumReaderStore';
import { ReadingProgressIndicator } from '@/components/reader/ReadingProgressIndicator';

vi.mock('@/lib/tauri', () => ({
  isAndroid: false,
  isTauri: false,
  api: {
    getBookReadingStats: vi.fn().mockResolvedValue({ total_seconds: 120 }),
  },
}));

describe('EPUB Reader UI Enhancements', () => {
  beforeEach(() => {
    useReadingSettings.getState().resetToDefaults();
    useReaderUIStore.setState({
      isTopBarVisible: false,
      isSidebarOpen: false,
      isSidebarDocked: false,
      isQuickFindOpen: false,
      isQuickSettingsOpen: false,
    });
  });

  it('applies reading profiles cleanly in useReadingSettings', () => {
    const store = useReadingSettings.getState();

    store.applyReadingProfile('night-focus');
    let state = useReadingSettings.getState();
    expect(state.theme).toBe('black');
    expect(state.brightness).toBe(0.85);
    expect(state.focusVignette).toBe(true);

    store.applyReadingProfile('speed-scroll');
    state = useReadingSettings.getState();
    expect(state.theme).toBe('sepia');
    expect(state.continuousFlow).toBe(true);
    expect(state.brightness).toBe(1.0);

    store.applyReadingProfile('day-study');
    state = useReadingSettings.getState();
    expect(state.theme).toBe('light');
    expect(state.width).toBe('narrow');
    expect(state.marginaliaEnabled).toBe(true);
    expect(state.continuousFlow).toBe(false);
  });

  it('tracks sidebar dock, quick find, and quick settings UI flags', () => {
    const ui = useReaderUIStore.getState();
    ui.toggleSidebarDocked();
    expect(useReaderUIStore.getState().isSidebarDocked).toBe(true);

    ui.setQuickFindOpen(true);
    expect(useReaderUIStore.getState().isQuickFindOpen).toBe(true);

    ui.setQuickSettingsOpen(true);
    expect(useReaderUIStore.getState().isQuickSettingsOpen).toBe(true);
  });

  it('opens desktop chapter scrubber on ReadingProgressIndicator and navigates on commit', () => {
    const onNavigate = vi.fn();
    render(
      <TooltipProvider>
        <ReadingProgressIndicator
          bookId={1}
          progressPercentage={25}
          totalChapters={5}
          currentChapterIndex={1}
          chapterTitles={['Prologue', 'Chapter 1', 'Chapter 2', 'Chapter 3', 'Epilogue']}
          onNavigateToChapter={onNavigate}
        />
      </TooltipProvider>
    );

    const toggle = screen.getByRole('button', { name: /chapter scrubber/i });
    fireEvent.click(toggle);

    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '3' } });
    fireEvent.mouseUp(slider);

    expect(onNavigate).toHaveBeenCalledWith(3);
  });
});
