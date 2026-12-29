import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  networkThrough,
  scanBookCharacterNetwork,
  clearCharacterNetworkMemoryCache,
} from '@/lib/characterTracker';
import { api } from '@/lib/tauri';

vi.mock('@/lib/tauri', () => ({
  api: {
    getBookChapter: vi.fn(),
  },
  isTauri: () => true,
  isAndroid: false,
}));

describe('characterTracker Network scanning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearCharacterNetworkMemoryCache();
  });

  it('scans chapters and builds co-occurrence edges with quotes', async () => {
    vi.mocked(api.getBookChapter).mockImplementation(async (_bookId, index) => {
      if (index === 0) {
        return {
          index: 0,
          title: 'Prologue',
          content: `
            <p>Elizabeth Bennet walked across the garden while Mr. Darcy stood near the window watching intently.</p>
            <p>"I have struggled in vain," Darcy said quietly to Elizabeth. "My feelings will not be repressed."</p>
            <p>Elizabeth looked at Darcy with surprise. Darcy then turned away towards the garden gate.</p>
          `,
          location: 'ch1.html',
        };
      }
      return null;
    });

    const network = await scanBookCharacterNetwork(1, 1);
    expect(network).toBeDefined();
    expect(network.characters.length).toBeGreaterThan(0);

    const names = network.characters.map((c) => c.name);
    const hasElizabeth = names.some((n) => n.includes('Elizabeth'));
    const hasDarcy = names.some((n) => n.includes('Darcy'));
    expect(hasElizabeth && hasDarcy).toBe(true);
    expect(network.edges).toHaveLength(1);

    if (network.edges.length > 0) {
      const edge = network.edges[0];
      expect(edge.chapters).toContain(0);
      expect(edge.weight).toBeGreaterThanOrEqual(1);
    }
  });

  it('rejects false-positive entities like Heart, Lye, Mr. Soldiers, and Leaping Dorkel', async () => {
    vi.mocked(api.getBookChapter).mockImplementation(async (_bookId, index) => {
      if (index === 0) {
        return {
          index: 0,
          title: 'Chapter 1',
          content: `
            <p>Then young Subaru stared into the darkness while noble Emilia approached with a warm smile.</p>
            <p>"My Heart beat quickly," Subaru said to Emilia, "eating canned Lye by mistake."</p>
            <p>Afterwards Subaru turned towards Emilia as Mr. Soldiers marched across the square while a Leaping Dorkel roared.</p>
          `,
          location: 'ch1.html',
        };
      }
      return null;
    });

    const network = await scanBookCharacterNetwork(2, 1);
    const names = network.characters.map((c) => c.name);

    // Legitimate characters are present
    expect(names.some((n) => n.includes('Subaru'))).toBe(true);
    expect(names.some((n) => n.includes('Emilia'))).toBe(true);

    // False positives are strictly rejected
    expect(names.some((n) => n.toLowerCase() === 'heart')).toBe(false);
    expect(names.some((n) => n.toLowerCase() === 'lye')).toBe(false);
    expect(names.some((n) => n.toLowerCase().includes('mr. soldiers'))).toBe(false);
    expect(names.some((n) => n.toLowerCase().includes('leaping dorkel'))).toBe(false);
  });

  function mockPages(...pages: string[]) {
    vi.mocked(api.getBookChapter).mockImplementation(async (_id, index) => ({
      index,
      title: '',
      content: pages[index],
      location: index + '.html',
    }));
  }

  it('counts short dialogue, initial names, accents and inline markup once', async () => {
    mockPages(
      '<nav>Mr. Wrong</nav><blockquote><p>Élise said.</p></blockquote><div>Anne-Marie smiled.</div><p>Élise met <i>Anne-Marie</i>.</p>',
    );
    const result = await scanBookCharacterNetwork(3, 1);
    expect(result.characters.map((c) => [c.name, c.totalMentions])).toEqual([
      ['Élise', 2],
      ['Anne-Marie', 2],
    ]);
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0].weight).toBe(1);
    expect(result.edges[0].sampleQuotes[0].quote).toBe('Élise met Anne-Marie.');
  });

  it('does not link overlapping names or a whole chapter without passage evidence', async () => {
    mockPages('<p>Cat spoke.</p><p>Cat smiled.</p><p>Caterpillar spoke.</p><p>Caterpillar replied.</p>');
    const data = await scanBookCharacterNetwork(4, 1);
    expect(data.characters.map((c) => c.name)).toEqual(['Cat', 'Caterpillar']);
    expect(data.edges).toEqual([]);
    await scanBookCharacterNetwork(4, 1);
    expect(api.getBookChapter).toHaveBeenCalledTimes(1);
  });

  it('does not guess a shared surname or count two titles as one person', async () => {
    mockPages(
      '<p>Jane Bennet said hello.</p><p>Elizabeth Bennet smiled.</p><p>Jane greeted Elizabeth.</p><p>Bennet saw Mr. Darcy.</p><p>Mrs. Darcy replied.</p>',
    );
    const data = await scanBookCharacterNetwork(5, 1);
    expect(data.characters.map((c) => c.name)).toEqual([
      'Jane Bennet',
      'Elizabeth Bennet',
      'Mr. Darcy',
      'Mrs. Darcy',
    ]);
    expect(data.edges).toHaveLength(1);
    expect(data.edges[0].sampleQuotes[0].quote).toBe('Jane greeted Elizabeth.');
  });

  it('keeps earlier short forms, counts and excerpts when moving the slider back', async () => {
    mockPages(
      '<p>Jane said hello to Lucy.</p><p>Lucy nodded.</p>',
      '<p>Jane Bennet greeted Lucy.</p><p>Jane met Lucy again.</p>',
    );
    const data = await scanBookCharacterNetwork(6, 2);
    expect(data.characters.find((c) => c.name === 'Jane Bennet')?.firstMention.chapterIndex).toBe(0);
    expect(data.edges[0].weight).toBe(3);
    const early = networkThrough(data, 0);
    expect(early.characters.find((c) => c.name === 'Jane')?.totalMentions).toBe(1);
    expect(early.edges[0]).toMatchObject({
      weight: 1,
      chapters: [0],
      sampleQuotes: [{ chapterIndex: 0, quote: 'Jane said hello to Lucy.' }],
    });
    expect(data.edges[0].sampleQuotes).toHaveLength(3);
  });

  it('recognizes dialogue after honorifics and merges supported name-order variants', async () => {
    mockPages(
      '<p>Subaru-kun greeted Emilia‑tan.</p><p>Emilia-san answered Subaru-kun.</p>',
      '<p>Subaru Natsuki nodded.</p><p>Natsuki Subaru replied.</p><p>Witch Cultists arrived. Witch Cultists waited.</p>',
    );
    const data = await scanBookCharacterNetwork(60, 2);
    expect(data.characters.map(c => [c.name, c.totalMentions])).toEqual([
      ['Subaru Natsuki', 4], ['Emilia', 2],
    ]);
    expect(data.edges).toHaveLength(1);
    expect(data.edges[0].weight).toBe(2);
    expect(networkThrough(data, 0).characters.map(c => c.name)).toEqual(['Subaru', 'Emilia']);
    const early = await scanBookCharacterNetwork(60, 2, undefined, '', undefined, false, {
      chapter: 1, prefix: '<p>Emilia-tan nodded.</p>',
    });
    expect(JSON.stringify(early)).not.toContain('Natsuki');
  });

  it('keeps reversed names separate when they share a scene or lack honorific evidence', async () => {
    mockPages(
      '<p>Akira-san said hello.</p><p>Akira smiled.</p><p>Akira Sato greeted Sato Akira.</p>' +
      '<p>James Dean spoke.</p><p>Dean James replied.</p><p>James said yes.</p><p>Dean nodded.</p>',
    );
    const data = await scanBookCharacterNetwork(61, 1);
    expect(data.characters.map(c => c.name)).toEqual(expect.arrayContaining([
      'Akira Sato', 'Sato Akira', 'James Dean', 'Dean James',
    ]));
  });

  it('reads past chapter 30 and reindexes a changed book', async () => {
    mockPages(...Array(30).fill(''), '<p>Sam said hello.</p><p>Sam waved.</p>');
    const data = await scanBookCharacterNetwork(7, 31, undefined, 'v1');
    expect(data.characters[0].firstMention.chapterIndex).toBe(30);
    expect(networkThrough(data, 0).characters).toEqual([]);
    mockPages('<p>Lin said hello.</p><p>Lin waved.</p>');
    expect((await scanBookCharacterNetwork(7, 1, undefined, 'v2')).characters[0].name).toBe('Lin');
    mockPages('<p>Jo said hello.</p><p>Jo waved.</p>');
    expect((await scanBookCharacterNetwork(7, 1, undefined, 'v3')).characters[0].name).toBe('Jo');
  });

  it('never persists incomplete scans or reuses them on retry', async () => {
    mockPages('<p>Luna spoke.</p><p>Luna replied.</p>', '<p>Luna met Mr. Reed.</p>');
    vi.mocked(api.getBookChapter).mockRejectedValueOnce(new Error('Transient read failure'));
    expect((await scanBookCharacterNetwork(8, 2)).skippedChapters).toEqual([0]);
    expect((await scanBookCharacterNetwork(8, 2)).edges).toHaveLength(1);
    expect(api.getBookChapter).toHaveBeenCalledTimes(4);
  });
});

describe('character identity and corrections', () => {
  it('keeps links after correcting a name, including after undo', async () => {
    const { applyOverridesToNetwork, saveCharacterOverride, removeCharacterOverride } = await import(
      '@/lib/characterOverrideService'
    );
    vi.mocked(api.getBookChapter).mockResolvedValue({
      index: 0,
      title: '',
      location: '',
      content: '<p>Alice spoke to Mr. Grey.</p><p>Alice smiled.</p>',
    });
    const data = await scanBookCharacterNetwork(22, 1);
    saveCharacterOverride(
      22,
      {
        originalName: 'Alice',
        resolvedName: 'Alicia',
        imageUrl: null,
        source: 'custom',
        updatedAt: Date.now(),
      },
      'A story',
    );
    expect(applyOverridesToNetwork(22, data).edges[0]).toMatchObject({
      source: 'Alicia',
      target: 'Mr. Grey',
    });
    removeCharacterOverride(22, 'Alice', 'A story');
    expect(applyOverridesToNetwork(22, data).edges[0].source).toBe('Alice');
  });

  it('checks whole title words before accepting a portrait', async () => {
    const { matchesBookContext } = await import('@/lib/characterImageService');
    expect(matchesBookContext('The Time Machine', 'The Last Kingdom')).toBe(false);
    expect(matchesBookContext('It', 'Little Women')).toBe(false);
    expect(
      matchesBookContext(
        'Re:Zero - Starting Life in Another World, Vol. 3.epub',
        'Re:Zero − Starting Life in Another World',
      ),
    ).toBe(true);
    expect(matchesBookContext('Pride and Prejudice', 'Pride & Prejudice (film)')).toBe(true);
  });
});
