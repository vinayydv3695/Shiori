import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SavedReadingProfiles } from '@/components/reader/SavedReadingProfiles';
import { ReadingProgressIndicator } from '@/components/reader/ReadingProgressIndicator';
import { useReadingSettings } from '@/store/premiumReaderStore';
import { useMangaSettingsStore } from '@/store/mangaReaderStore';
import { TooltipProvider } from '@/components/ui/tooltip';
import { capturePlace, restorePlace, encodePlace, decodeOffset } from '@/lib/readingPlace';

vi.mock('@/lib/tauri', () => ({
  isAndroid: false,
  isTauri: false,
  api: { getBookReadingStats: async () => ({ total_seconds: 0 }) },
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  useReadingSettings.getState().resetToDefaults();
});

it('preserves legacy chapter and block fields and rejects mismatched offsets', () => {
  const saved = encodePlace({ chapter: 2, ratio: 0.35, offset: 570 }, 3);
  expect(saved).toBe('chapter_2:scroll_0.350000:b3:t570');
  expect(decodeOffset(saved, 2)).toBe(570);
  expect(decodeOffset(saved, 1)).toBeUndefined();
  expect(decodeOffset('chapter_2:scroll_0.3:b3', 2)).toBeUndefined();
  expect(encodePlace({ chapter: 0, ratio: 0 })).toBe('chapter_0');
});

it.each([false, true])('restores a text offset across new line breaks and highlights, paged=%s', (paged) => {
  const canvas = document.createElement('div');
  if (paged) canvas.className = 'premium-reading-canvas--paginated';
  canvas.innerHTML =
    '<div data-chapter-index="3"><div class="premium-chapter-content"><p>First line.Next line.</p></div></div>';
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
  Object.defineProperty(canvas, 'clientWidth', { value: 400 });
  canvas.scrollTo = vi.fn();
  const range = document.createRange();
  const rect = () =>
    range.endContainer.textContent === 'Next line.'
      ? new DOMRect(820, 180, 5, 20)
      : range.endOffset <= 11
        ? new DOMRect(-40, -40, 5, 20)
        : new DOMRect(10, 10, 5, 20);
  Object.defineProperty(range, 'getClientRects', { value: () => [rect()] });
  vi.spyOn(document, 'createRange').mockReturnValue(range);
  const place = capturePlace(canvas, 3);
  expect(place.offset).toBe(11);
  canvas.querySelector('p')!.innerHTML = 'First line.<mark>Next line.</mark>';
  expect(restorePlace(canvas, place)).toBe(true);
  if (paged) expect(canvas.scrollTo).toHaveBeenCalledWith({ left: 800, top: 0, behavior: 'instant' });
  else expect(canvas.scrollTop).toBe(178);
  expect(restorePlace(canvas, { ...place, offset: 2000 })).toBe(false);
});

it('saves and restores personal profiles independently for books and manga', () => {
  useReadingSettings.setState({ fontSize: 23, hyphenate: false, theme: 'sepia' });
  const { unmount } = render(<SavedReadingProfiles />);
  fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Evening' } });
  fireEvent.click(screen.getByText('Save current'));
  unmount();
  useReadingSettings.setState({ fontSize: 16, hyphenate: true });
  const manga = render(<SavedReadingProfiles manga />);
  expect(screen.queryByText('Evening')).toBeNull();
  useMangaSettingsStore.setState({ stripMargin: 17 });
  fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Panels' } });
  fireEvent.click(screen.getByText('Save current'));
  useMangaSettingsStore.setState({ stripMargin: 0 });
  fireEvent.click(screen.getByText('Panels'));
  expect(useMangaSettingsStore.getState().stripMargin).toBe(17);
  manga.unmount();
  render(<SavedReadingProfiles />);
  fireEvent.click(screen.getByText('Evening'));
  expect(useReadingSettings.getState()).toMatchObject({ fontSize: 23, hyphenate: false, theme: 'sepia' });
  fireEvent.click(screen.getByLabelText('Remove Evening'));
  expect(screen.queryByText('Evening')).toBeNull();
});

it('learns pace from distance read during a minute despite frequent progress updates', async () => {
  vi.useFakeTimers();
  const view = (progress: number) => (
    <TooltipProvider>
      <ReadingProgressIndicator
        bookId={1}
        progressPercentage={40}
        chapterWordCount={1000}
        chapterProgress={progress}
      />
    </TooltipProvider>
  );
  const { rerender } = render(view(0.4));
  for (let n = 1; n <= 6; n++) {
    rerender(view(0.4 + n * 0.05));
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
  }
  expect(localStorage.getItem('shiori_user_reading_wpm')).toBe('232');
});
