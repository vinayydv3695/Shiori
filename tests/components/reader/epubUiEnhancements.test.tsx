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

  it('uses the 750ms paper turn by default and migrates the stock slide only', async () => {
    const defaults = { animationStyle: 'curl', pageFlipEnabled: true, pageFlipSpeed: 750 };
    expect(useReadingSettings.getState()).toMatchObject(defaults);
    const migrate = useReadingSettings.persist.getOptions().migrate!;
    const old = { animationStyle: 'slide', pageFlipSpeed: 300, pageFlipEnabled: true };
    expect(await migrate(old, 5)).toMatchObject(defaults);
    expect(await migrate({...old, pageFlipEnabled: false}, 5)).toMatchObject({pageFlipEnabled:false});
    expect(await migrate({...old, pageFlipSpeed: 450}, 5)).toMatchObject({pageFlipSpeed:450});
  });

  it('keeps Paper enabled in Scroll and starts paging when explicitly chosen in Continuous', () => {
    const settings = useReadingSettings.getState();
    settings.setIsPaginated(false);
    expect(useReadingSettings.getState().pageFlipEnabled).toBe(true);
    settings.setAnimationStyle('curl');
    expect(useReadingSettings.getState().isPaginated).toBe(true);
    settings.setContinuousFlow(true);
    settings.setPageFlipEnabled(false);
    settings.setAnimationStyle('curl');
    expect(useReadingSettings.getState()).toMatchObject({
      continuousFlow: false, isPaginated: true, pageFlipEnabled: true, animationStyle: 'curl',
    });
    settings.setPageFlipEnabled(false);
    settings.setIsPaginated(false);
    expect(useReadingSettings.getState().pageFlipEnabled).toBe(false);
  });

  it('applies reading profiles cleanly in useReadingSettings', () => {
    const store = useReadingSettings.getState();

    store.setWidth('narrow');
    store.applyReadingProfile('night-focus');
    let state = useReadingSettings.getState();
    expect(state.theme).toBe('black');
    expect(state.width).toBe('full');
    expect(state.brightness).toBe(0.85);
    expect(state.focusVignette).toBe(true);

    store.setWidth('medium');
    store.applyReadingProfile('speed-scroll');
    state = useReadingSettings.getState();
    expect(state.theme).toBe('sepia');
    expect(state.width).toBe('full');
    expect(state.continuousFlow).toBe(true);
    expect(state.brightness).toBe(1.0);

    store.setWidth('wide');
    store.applyReadingProfile('day-study');
    state = useReadingSettings.getState();
    expect(state.theme).toBe('light');
    expect(state.width).toBe('full');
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
