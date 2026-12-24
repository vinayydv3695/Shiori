import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/tauri';
import { scanBookCharacterNetwork } from '@/lib/characterTracker';
import { getChapterCatchUpData } from '@/lib/catchUpService';
import { getCharacterRecap, getChapterCatchUpRecap } from '@/lib/ai/aiClient';
import { readBoundary } from '@/lib/storyBoundary';
import { familyLinks, storyTimeline } from '@/lib/storyEvidence';

const settings = vi.hoisted(() => ({
  enabled: false,
  getActiveConfig: () => ({ provider: 'openai', model: 'test', apiKey: 'test' }),
}));
vi.mock('@/store/aiStore', () => ({ useAIStore: { getState: () => settings } }));
vi.mock('@/lib/tauri', () => ({
  isTauri: false,
  api: { getBookChapter: vi.fn(), getBookChapterCount: async () => 3, searchBooks: vi.fn() },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  settings.enabled = false;
});

const page = (content: string) => ({ content, index: 0, title: '', location: '' });
const cast = '<p>Rem said hello. Ram smiled.</p><p>Rem met Ram.</p>';
const scan = (prefix: string) =>
  scanBookCharacterNetwork(77, 3, undefined, '', undefined, false, { chapter: 0, prefix });

it('resolves titles and honorifics without merging speakers or including a manor', async () => {
  const paragraph = '<p>Subaru spoke to Emilia. Emilia-tan smiled at Rem. Rem nodded.</p>';
  const data = await scan(
    paragraph.repeat(5) +
      '<p>Rem Subaru replied.</p>' +
      '<p>Subaru Natsuki said hello.</p><p>Sir Subaru smiled. Mr. Subaru arrived.</p>' +
      '<p>Emilia walked to Roswaal Manor.</p>'.repeat(3),
  );
  expect(data.characters.map((c) => c.name).sort()).toEqual(['Emilia', 'Rem', 'Subaru Natsuki']);
});

it('isolates a partial chapter from cached full scans and later positions', async () => {
  vi.mocked(api.getBookChapter).mockResolvedValue(page('<p>Violet spoke. Violet smiled.</p>'));
  await scanBookCharacterNetwork(77, 3, undefined, '', undefined, true);
  vi.mocked(api.getBookChapter).mockClear();
  const later = await scan(
    cast + '<p>At times like these they remembered that Rem and Ram were actually sisters.</p>',
  );
  expect(familyLinks(later)).toMatchObject([{ from: 'Ram', to: 'Rem', kind: 'sibling' }]);
  const earlier = await scan(cast);
  expect(familyLinks(earlier)).toEqual([]);
  expect(JSON.stringify(earlier)).not.toMatch(/Violet|sisters/);
  expect(api.getBookChapter).not.toHaveBeenCalled();
  const offsets = storyTimeline(earlier).map((event) => event.offset);
  expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
});

it('requires explicit kinship and preserves parent direction', async () => {
  expect(familyLinks(await scan(cast + '<p>Imagine Rem and Ram were sisters.</p>'))).toEqual([]);
  expect(familyLinks(await scan(cast + '<p>Ram is Rem’s daughter.</p>'))).toMatchObject([
    { from: 'Rem', to: 'Ram', kind: 'parent' },
  ]);
});

it('skips illustrations without reading the current chapter or leaking its ending', async () => {
  const prose = '<p>Naomi arrived at the garden gate early and waited patiently for the others.</p>';
  expect(await getChapterCatchUpData(1, 0)).toBeNull();
  expect(await getChapterCatchUpData(1, 0, undefined, prose)).toMatchObject({ chapterIndex: 0 });
  expect(api.getBookChapter).not.toHaveBeenCalled();
  vi.mocked(api.getBookChapter).mockResolvedValueOnce(page('<img/>')).mockResolvedValueOnce(page(prose));
  expect(await getChapterCatchUpData(1, 2)).toMatchObject({ chapterIndex: 0 });
  expect(vi.mocked(api.getBookChapter).mock.calls).toEqual([
    [1, 1],
    [1, 0],
  ]);
});

it.each(['', 'premium-reading-canvas--paginated', 'premium-reading-canvas--two-page'])(
  'stops within a paragraph before visible text in layout %s',
  (mode) => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div class="premium-reading-canvas ' +
      mode +
      '"><div data-chapter-index="1"><div class="premium-chapter-content"><p>Earlier.Visible.Future.</p></div></div></div>';
    const canvas = root.firstElementChild!;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 500);
    canvas.firstElementChild!.getBoundingClientRect = canvas.getBoundingClientRect;
    const range = document.createRange();
    Object.defineProperty(range, 'getClientRects', {
      value: () => {
        const end = range.endOffset <= 8 ? -10 : 20;
        return [mode ? new DOMRect(end, 10, 5, 5) : new DOMRect(10, end, 5, 5)];
      },
    });
    const spy = vi.spyOn(document, 'createRange').mockReturnValue(range);
    try {
      expect(readBoundary(2, root)).toEqual({ chapter: 1, prefix: '<p>Earlier.</p>' });
    } finally {
      spy.mockRestore();
    }
  },
);

it('requires enabled AI and never retrieves library context for either recap', async () => {
  const fetcher = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'Summary' } }] })),
  );
  vi.stubGlobal('fetch', fetcher);
  await expect(getCharacterRecap('Rem', { selectedText: cast })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  settings.enabled = true;
  await getChapterCatchUpRecap('Hidden title', 'Hidden chapter', cast);
  await getCharacterRecap('Rem', { selectedText: cast });
  expect(api.searchBooks).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const [, init] of fetcher.mock.calls) {
    expect(init.body).toContain('Rem said hello');
    expect(init.body).not.toContain('Hidden');
  }
});

it('reuses only completed chapters on page turns and discards a later prefix on rewind', async () => {
  const session = {};
  vi.mocked(api.getBookChapter).mockResolvedValue(page(cast));
  const read = (prefix: string) =>
    scanBookCharacterNetwork(88, 3, undefined, 'v1', undefined, false, { chapter: 1, prefix }, session);
  await read('<p>Violet spoke. Violet smiled.</p>');
  const early = await read('<p>Rem smiled.</p>');
  expect(api.getBookChapter).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(early)).not.toContain('Violet');
  expect(early.characters.find((c) => c.name === 'Rem')?.totalMentions).toBe(3);
});

it('hides false matches across all story views and restores them only in this book', async () => {
  const { getHiddenCharacters, setCharacterHidden, visibleCast } = await import('@/lib/characterOverrideService');
  const data = await scan(cast + '<p>Rem and Ram are sisters.</p>');
  setCharacterHidden(77, 'Ram', true);
  const hidden = visibleCast(data, getHiddenCharacters(77));
  expect(hidden.characters.map(c => c.name)).toEqual(['Rem']);
  expect(familyLinks(hidden)).toEqual([]);
  expect(storyTimeline(hidden).flatMap(event => event.names)).toEqual(['Rem']);
  expect(getHiddenCharacters(78)).toEqual([]);
  setCharacterHidden(77, 'Ram', false);
  expect(familyLinks(visibleCast(data, getHiddenCharacters(77)))).toHaveLength(1);
});
