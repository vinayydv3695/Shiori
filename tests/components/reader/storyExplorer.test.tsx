import { isTouchOnSelectionOrModal } from '@/lib/selectionLock';
import { selectCharacter } from './selectCharacter'
import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StoryExplorer } from '@/components/reader/StoryExplorer';
import { charactersInExcerpt } from '@/lib/characterTracker';

const quote = 'Ram is Rem’s sister.';
const data = {
  characters: charactersInExcerpt('<p>Ram smiled. Rem spoke.</p><p>Ram greeted Rem.</p>'),
  edges: [
    { source: 'Ram', target: 'Rem', chapters: [2], weight: 1, sampleQuotes: [{ chapterIndex: 2, quote }] },
  ],
};

it('focuses a relative and opens the passage behind the link', () => {
  const jump = vi.fn();
  render(<StoryExplorer mode="family" data={data} jump={jump} />);
  fireEvent.click(screen.getByRole('button', { name: /Sibling · Rem/ }));
  expect(screen.getByRole('combobox')).toHaveTextContent('Rem');
  fireEvent.click(screen.getByRole('button', { name: /Read chapter 3/ }));
  expect(jump).toHaveBeenCalledWith(2, 'Ram', quote);
});

it('filters the timeline and opens a shared passage for the chosen person', async () => {
  const jump = vi.fn();
  render(<StoryExplorer mode="timeline" data={data} jump={jump} />);
  await selectCharacter('Focus on a character', 'Rem')
  expect(screen.getAllByText(/First mention/)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /Shared passage/ }));
  expect(jump).toHaveBeenCalledWith(2, 'Rem', quote);
});

it('keeps timeline filter taps inside the sidebar, including the portalled All characters option', async () => {
  const jump = vi.fn()
  const outside = vi.fn()
  function readerGesture(event: React.SyntheticEvent) {
    if (!isTouchOnSelectionOrModal(event.target as Element)) outside()
  }
  const scroll = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView ??= () => {}
  try {
    render(
      <div onClick={readerGesture} onTouchStart={readerGesture} onTouchEnd={readerGesture}>
        <div className="premium-sidebar">
          <StoryExplorer mode="timeline" data={data} jump={jump} />
        </div>
      </div>
    )
    for (const name of ['Rem', 'All characters']) {
      fireEvent.click(screen.getByRole('combobox'))
      const item = await screen.findByRole('option', {name})
      fireEvent.touchStart(item)
      fireEvent.touchEnd(item)
      fireEvent.click(item)
      expect(screen.getByRole('combobox')).toHaveTextContent(name)
      expect(outside).not.toHaveBeenCalled()
      expect(jump).not.toHaveBeenCalled()
    }
    expect(screen.getAllByText(/First mention/)).toHaveLength(2)
  } finally {
    Element.prototype.scrollIntoView = scroll
  }
})
