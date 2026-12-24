import type { CharacterNetworkData } from './characterTracker';

export interface StoryEvent {
  chapter: number;
  offset: number;
  names: string[];
  quote: string;
  introduction: boolean;
}

export function storyTimeline(data: CharacterNetworkData): StoryEvent[] {
  const events: StoryEvent[] = data.characters.map((c) => ({
    chapter: c.firstMention.chapterIndex,
    offset: c.firstMention.charOffset,
    names: [c.name],
    quote: c.firstMention.sentenceSnippet,
    introduction: true,
  }));
  const passages = new Map<string, StoryEvent>();
  for (const edge of data.edges) {
    for (const { chapterIndex, quote, offset = 0 } of edge.sampleQuotes) {
      const key = JSON.stringify([chapterIndex, quote]);
      const event = passages.get(key);
      if (event) {
        for (const name of [edge.source, edge.target])
          if (!event.names.includes(name)) event.names.push(name);
        event.offset = Math.min(offset, event.offset);
      } else {
        passages.set(key, {
          chapter: chapterIndex,
          offset,
          names: [edge.source, edge.target],
          quote,
          introduction: false,
        });
      }
    }
  }
  return events
    .concat([...passages.values()])
    .sort(
      (a, b) =>
        a.chapter - b.chapter || a.offset - b.offset || Number(b.introduction) - Number(a.introduction),
    );
}

export type FamilyLink = {
  from: string;
  to: string;
  kind: 'parent' | 'sibling' | 'spouse';
  chapter: number;
  quote: string;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Only use direct, named kinship statements. A common surname, nearby mention,
// or pronoun alone cannot establish a family connection.
export function familyLinks(data: CharacterNetworkData): FamilyLink[] {
  const owners = new Map<string, number>();
  for (const c of data.characters) {
    for (const word of new Set(c.name.split(' '))) owners.set(word, (owners.get(word) ?? 0) + 1);
  }
  const pattern = (name: string) => {
    const names = [name, ...name.split(' ').filter((w) => owners.get(w) === 1 && w.length >= 3)];
    return '(?<![\\p{L}\\p{M}-])(?:' + [...new Set(names)].map(escape).join('|') + ')(?![\\p{L}\\p{M}-])';
  };
  const role =
    '(?:older |younger |elder |little |twin |big )?(mother|father|parent|daughter|son|child|sister|brother|sibling|wife|husband|spouse)';
  const result = new Map<string, FamilyLink>();
  for (const edge of data.edges) {
    for (const [a, b] of [
      [edge.source, edge.target],
      [edge.target, edge.source],
    ]) {
      const x = pattern(a),
        y = pattern(b);
      const direct = new RegExp(x + ' (?:is|was) ' + y + '[’\x27]s ' + role + '\\b', 'iu');
      const apposition = new RegExp(y + '[’\x27]s ' + role + ',? ' + x, 'iu');
      const of = new RegExp(x + '(?:, | (?:is|was) (?:the )?)' + role + ' of ' + y, 'iu');
      const together = new RegExp(
        x + ' and ' + y + ' (?:are|were) (?:actually )?(?:twin )?(?:sisters|brothers|siblings|twins)\\b',
        'iu',
      );
      for (const { quote, chapterIndex } of edge.sampleQuotes) {
        if (
          !/\b(?:mother|father|parent|daughter|son|child|sisters?|brothers?|siblings?|twins?|wife|husband|spouse)\b/i.test(
            quote,
          )
        )
          continue;
        const text = quote.replace(/\s+/g, ' ');
        const match = direct.exec(text) || apposition.exec(text) || of.exec(text) || together.exec(text);
        if (!match) continue;
        const sentence = text.slice(0, match.index).split(/[.!?]/).pop() ?? '';
        if (
          /\b(?:if|wish|imagine|pretend|whether|maybe|perhaps|not|never)\b/i.test(sentence) ||
          /\blike\s*$/i.test(sentence) ||
          /^[^.!?]*\?/.test(text.slice(match.index))
        )
          continue;
        const relation = (match[1] ?? 'sibling').toLowerCase();
        const child = ['child', 'daughter', 'son'].includes(relation);
        const kind =
          child || ['mother', 'father', 'parent'].includes(relation)
            ? 'parent'
            : ['wife', 'husband', 'spouse'].includes(relation)
              ? 'spouse'
              : 'sibling';
        const [from, to] = kind === 'parent' ? (child ? [b, a] : [a, b]) : [a, b].sort();
        const key = JSON.stringify([from, to, kind]);
        if (!result.has(key)) result.set(key, { from, to, kind, chapter: chapterIndex, quote });
      }
    }
  }
  return [...result.values()];
}
