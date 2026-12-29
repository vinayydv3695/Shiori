import type { StoryBoundary } from './storyBoundary';
import { api } from '@/lib/tauri';
import { logger } from '@/lib/logger';

export interface CharacterFirstMention {
  chapterIndex: number;
  sentenceSnippet: string;
  charOffset: number;
}

export interface TrackedCharacter {
  name: string;
  totalMentions: number;
  mentionsByChapter?: Record<number, number>;
  firstForm?: string;
  namedIn?: number;
  firstMention: CharacterFirstMention;
  chapters: number[];
  avatarColor: string;
  nativeName?: string;
  imageUrl?: string;
  originalExtractedName?: string;
}

export interface CharacterInteractionQuote {
  offset?: number;
  chapterIndex: number;
  quote: string;
}

export interface CharacterInteractionEdge {
  source: string;
  target: string;
  weight: number;
  chapters: number[];
  sampleQuotes: CharacterInteractionQuote[];
  scenesByChapter?: Record<number, number>;
}

export interface CharacterNetworkData {
  characters: TrackedCharacter[];
  edges: CharacterInteractionEdge[];
  chapterCount?: number;
  skippedChapters?: number[];
}

// Pronouns that must never be considered character names
const PRONOUNS = new Set([
  'she',
  'he',
  'it',
  'we',
  'they',
  'you',
  'i',
  'her',
  'him',
  'his',
  'hers',
  'himself',
  'herself',
  'its',
  'itself',
  'them',
  'theirs',
  'themselves',
  'our',
  'ours',
  'ourselves',
  'my',
  'me',
  'myself',
  'your',
  'yours',
  'yourself',
  'yourselves',
  'someone',
  'somebody',
  'something',
  'anyone',
  'anybody',
  'anything',
  'everyone',
  'everybody',
  'everything',
  'nobody',
  'nothing',
  'none',
  'who',
  'whom',
  'whose',
  'whoever',
  'whomever',
  'whatever',
  'whichever',
]);

// Non-person object/location suffixes that should not be classified as characters
const OBJECT_OR_LOCATION_SUFFIXES = new Set([
  'manor', 'highway', 'village', 'cult',
  'island',
  'islands',
  'town',
  'city',
  'mountain',
  'mountains',
  'river',
  'sea',
  'ocean',
  'world',
  'kingdom',
  'country',
  'empire',
  'street',
  'castle',
  'forest',
  'valley',
  'port',
  'bay',
  'ship',
  'fruit',
  'hat',
  'cap',
  'sword',
  'gun',
  'story',
  'piece',
  'novel',
  'family',
  'blue',
  'cleaner',
  'palace',
  'house',
  'room',
  'inn',
  'drive',
  'lane',
  'road',
  'avenue',
  'boulevard',
  'station',
  'express',
  'thousand',
  'hundred',
  'hall',
  'corridor',
  'cupboard',
  'stairs',
  'dungeon',
  'office',
  'ground',
  'grounds',
  'pitch',
  'dormitory',
  'classroom',
  'shop',
  'pub',
  'alley',
  'bank',
]);

const CALENDAR_WORDS = new Set([
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'chapter',
  'book',
  'part',
  'act',
  'scene',
]);

const COMMON_NON_NAMES = new Set([
  'both', 'dumbest', 'guest', 'sister', 'brother', 'master', 'sis',
  'ladyship',
  'lordship',
  'whenever',
  'presently',
  'little',
  'young',
  'poor',
  'old',
  'however',
  'thank',
  'great',
  'ugh',
  'hush',
  'nay',
  'soo',
  'truly',
  'yet',
  'why',
  'st',
  'an',
  'the',
  'and',
  'but',
  'or',
  'for',
  'nor',
  'as',
  'in',
  'on',
  'at',
  'of',
  'to',
  'from',
  'with',
  'if',
  'then',
  'now',
  'thus',
  'there',
  'here',
  'so',
  'dear',
  'upon',
  'do',
  'does',
  'did',
  'was',
  'were',
  'had',
  'has',
  'have',
  'is',
  'are',
  'be',
  'being',
  'one',
  'two',
  'all',
  'some',
  'more',
  'another',
  'last',
  'first',
  'every',
  'most',
  'out',
  'up',
  'down',
  'said',
  'cried',
  'asked',
  'replied',
  'answered',
  'soon',
  'much',
  'mr',
  'mrs',
  'ms',
  'dr',
  'sir',
  'miss',
  'lady',
  'lord',
  'captain',
  'professor',
  'majesty',
  'not',
  'whoa',
  'stop',
  'listen',
  'wait',
  'look',
  'come',
  'take',
  'tell',
  'keep',
  'let',
  'leave',
  'damn',
  'please',
  'hello',
  'hey',
  'yes',
  'no',
  'oh',
  'ah',
  'alas',
  'unable',
  'especially',
  'suddenly',
  'immediately',
  'meanwhile',
  'perhaps',
  'maybe',
  'unfortunately',
  'certainly',
  'naturally',
  'obviously',
  'actually',
  'indeed',
  'finally',
  'slowly',
  'quickly',
  'quietly',
  'gently',
  'softly',
  'loudly',
  'silently',
  'somewhere',
  'anywhere',
  'nowhere',
  'everywhere',
  'somehow',
  'anyhow',
  'don',
  'yeah',
  'yep',
  'nope',
  'okay',
  'well',
  'fine',
  'alright',
  'sure',
  'true',
  'false',
  'good',
  'bad',
  'never',
  'ever',
  'always',
  'sometimes',
  'still',
  'even',
  'though',
  'although',
  'because',
  'since',
  'after',
  'before',
  'while',
  'when',
  'where',
  'why',
  'what',
  'how',
  'who',
  'which',
  'that',
  'this',
  'these',
  'those',
  'such',
  'only',
  'same',
  'than',
  'too',
  'very',
  'can',
  'will',
  'just',
  'should',
  'would',
  'could',
  'about',
  'around',
  'across',
  'against',
  'along',
  'among',
  'behind',
  'below',
  'beneath',
  'beside',
  'between',
  'beyond',
  'during',
  'except',
  'inside',
  'outside',
  'through',
  'toward',
  'towards',
  'under',
  'within',
  'without',
]);

// Common nouns, anatomical parts, food, materials, sins/authorities, concepts, collective nouns
const NON_CHARACTER_NOUNS = new Set([
  'heart',
  'mind',
  'soul',
  'spirit',
  'body',
  'head',
  'face',
  'eyes',
  'ears',
  'mouth',
  'throat',
  'chest',
  'stomach',
  'belly',
  'breath',
  'blood',
  'flesh',
  'bone',
  'bones',
  'lye',
  'salt',
  'sugar',
  'bread',
  'meat',
  'water',
  'wine',
  'beer',
  'tea',
  'coffee',
  'fire',
  'ice',
  'stone',
  'earth',
  'wind',
  'shadow',
  'light',
  'darkness',
  'thunder',
  'gluttony',
  'sloth',
  'lust',
  'wrath',
  'pride',
  'greed',
  'envy',
  'vanity',
  'vainglory',
  'melancholy',
  'witch cultists',
  'cor leonis',
  'al shamak',
  'minya',
  'murak',
  'ur goa',
  'el goa',
  'soldiers',
  'guards',
  'knights',
  'officers',
  'citizens',
  'villagers',
  'bandits',
  'monsters',
  'beasts',
  'servants',
  'people',
  'maids',
  'children',
]);

const PLURAL_OR_COLLECTIVE_HONORIFIC =
  /^(?:Mr|Mrs|Ms|Miss|Dr|Lord|Lady|Sir|Captain|Professor)\.?\s+(?:soldiers|guards|knights|officers|citizens|villagers|bandits|monsters|beasts|servants|people|men|women|children|maids)\b/i;

// Theme-harmonized avatar palettes — rich antique bookplate & parchment leather tones
const AVATAR_PALETTES = [
  'linear-gradient(135deg, #8B6914, #6E5310)', // Antique Gold
  'linear-gradient(135deg, #7C5C2D, #5C411B)', // Warm Saddle Bronze
  'linear-gradient(135deg, #6E3B46, #522730)', // Vintage Burgundy Wine
  'linear-gradient(135deg, #4A5868, #364352)', // Muted Book Slate
  'linear-gradient(135deg, #4C5E4A, #374635)', // Deep Forest Olive
  'linear-gradient(135deg, #8A523A, #6C3C28)', // Warm Terracotta Clay
  'linear-gradient(135deg, #634C68, #4B3650)', // Antique Plum Velvet
  'linear-gradient(135deg, #5A4036, #422D24)', // Deep Mahogany Umber
  'linear-gradient(135deg, #736340, #56482B)', // Aged Bookbinder Bronze
  'linear-gradient(135deg, #423F3C, #2E2B29)', // Warm Charcoal Iron
];

export function getAvatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const idx = Math.abs(hash) % AVATAR_PALETTES.length;
  return AVATAR_PALETTES[idx];
}

/**
 * Extracts a complete, grammatically intact sentence surrounding the match
 */
function extractCleanSentence(text: string, matchIndex: number, matchLength: number): string {
  let start = matchIndex;
  while (start > 0 && !/[.!?\n]/.test(text[start - 1])) {
    start--;
  }
  while (start < matchIndex && /[\s\r\n"“'‘(\[]/.test(text[start])) {
    start++;
  }

  let end = matchIndex + matchLength;
  while (end < text.length && !/[.!?\n]/.test(text[end])) {
    end++;
  }
  if (end < text.length && /[.!?]/.test(text[end])) {
    end++;
  }

  let sentence = text.slice(start, end).trim();

  // Strip leading/trailing quote fragments, empty quotation pairs like "" or “ ”, or stray punctuation
  sentence = sentence
    .replace(/^(?:["'“‘]\s*["'”’]|["'“‘—–,.;:]|\s)+/g, '')
    .replace(/(?:["'“‘]\s*["'”’]|["'”’—–,.;:]|\s)+$/g, '')
    .trim();

  // If the sentence is extremely short, include the subsequent sentence for context
  if (sentence.length < 30 && end < text.length) {
    let nextEnd = end;
    while (nextEnd < text.length && !/[.!?\n]/.test(text[nextEnd])) {
      nextEnd++;
    }
    if (nextEnd < text.length && /[.!?]/.test(text[nextEnd])) {
      nextEnd++;
    }
    const combined = text.slice(start, nextEnd).trim();
    if (combined.length <= 180) {
      sentence = combined
        .replace(/^(?:["'“‘]\s*["'”’]|["'“‘—–,.;:]|\s)+/g, '')
        .replace(/(?:["'“‘]\s*["'”’]|["'”’—–,.;:]|\s)+$/g, '')
        .trim();
    }
  }

  if (matchIndex - start > 145) return excerpt(text, matchIndex, matchIndex + matchLength);
  if (sentence.length > 200) {
    return sentence.slice(0, 190).replace(/\s+\S*$/, '') + '...';
  }

  return sentence;
}

// Keep internal apostrophes, accents and hyphens. A token cannot start inside
// a longer word, even if that word contains a capital letter.
const WORD = /[\p{L}\p{M}]+(?:[-‐‑’'][\p{L}\p{M}]+)*/gu;
const PROPER = /^\p{Lu}[\p{L}\p{M}]+(?:[-’'][\p{L}\p{M}]+)*$/u;
const TITLE =
  /^(Mr|Mrs|Ms|Miss|Madame|Dr|Doctor|Lord|Lady|Sir|Captain|Professor|Father|Prince|Princess|King|Queen|Duke|Duchess)$/;
const SPEECH =
  /^(?:said|asked|replied|answered|cried|shouted|whispered|muttered|exclaimed|called|continued|remarked|added|began|spoke|laughed|sighed|smiled|frowned|nodded|turned|stood|stepped|walked|looked|thought|wondered|remembered|felt|knew|held|took|saw|leaned|sipped|arrived|entered|yelled|grabbed|pulled|pushed|sat|jumped|ran|stared|approached|listened|bowed|greeted|returned|watched|waved|waited|left|opened|whispered)\b/i;
const INTRO =
  /\b(?:said|asked|replied|answered|cried|whispered|shouted|exclaimed|named|known as|called|greeted|met|told|dear|addressed|consulted)\s+$/i;
const keyOf = (s: string) => s.replace(/’/g, "'").replace(/\./g, '').toLowerCase();
const compact = (s: string) => s.replace(/\s+/g, ' ').trim();
const HONORIFIC = /[-‐‑](?:san|sama|tan|kun|chan|dono|senpai|sensei)$/iu;
const bare = (s: string) => s.replace(/[’']s$/i, '').replace(HONORIFIC, '');

function validWord(s: string) {
  const lower = s.toLowerCase();
  return (
    PROPER.test(s) &&
    /\p{Ll}/u.test(s) &&
    !PRONOUNS.has(lower) &&
    !COMMON_NON_NAMES.has(lower) &&
    !NON_CHARACTER_NOUNS.has(lower) &&
    !CALENDAR_WORDS.has(lower) &&
    !OBJECT_OR_LOCATION_SUFFIXES.has(lower)
  );
}

type Hit = { key: string; start: number; end: number };
type Passage = { text: string; offset: number; chapter: number; hits: Hit[] };
type Candidate = {
  name: string;
  count: number;
  cues: number;
  locations: number;
  titled: boolean;
  honorific: boolean;
  parts: string[];
};

// Traverse once, including short dialogue and mixed div/p markup. Reading
// textContent on both a blockquote and its children would double the evidence.
function paragraphs(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (/^(?:afterword|copyright|newsletter|about the author|acknowledg[e]?ments)\b/i.test(
    (doc.body.textContent || '').trim().slice(0, 64))) return [];
  if (/^THE FULL PROJECT GUTENBERG/i.test(doc.title)) return [];
  // Some editions put the critical introduction and the novel in the same spine item.
  const start = doc.querySelector('[id="Chapter_I"],[id="chapter_1"],[id="chap01"]')?.closest('h1,h2,h3');
  if (start && doc.querySelector('#PREFACE,#LIST_OF_ILLUSTRATIONS')) {
    const front = doc.createRange();
    front.setStart(doc.body, 0);
    front.setEndBefore(start);
    front.deleteContents();
  }
  doc
    .querySelectorAll(
      'script,style,nav,header,footer,aside,.toc,#pg-header,#pg-footer,h1,h2,h3,h4,h5,h6,[hidden],[aria-hidden="true"]',
    )
    .forEach((el) => el.remove());
  for (const table of doc.querySelectorAll('table')) {
    if (table.querySelectorAll('a[href*="#"]').length >= 3 && !table.querySelector('p')) table.remove();
  }
  const blocks = new Set([
    'P',
    'DIV',
    'SECTION',
    'BLOCKQUOTE',
    'LI',
    'DD',
    'BR',
    'HR',
    'ARTICLE',
    'PRE',
    'TR',
  ]);
  const result: string[] = [];
  let buffer = '';
  function flush() {
    for (const line of buffer.split(/\n\s*\n/)) {
      const text = compact(line).normalize('NFC');
      if (text) result.push(text);
    }
    buffer = '';
  }
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let parent: Node | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (blocks.has(node.nodeName)) {
      flush();
      if (node.nodeName === 'HR') result.push('');
      parent = node;
    } else if (node.nodeType === Node.TEXT_NODE) {
      if (parent && !parent.contains(node)) {
        flush();
        parent = null;
      }
      buffer += node.nodeValue ?? '';
    }
  }
  flush();
  return result;
}

function indexText(text: string, candidates: Map<string, Candidate>, lower: Map<string, number>) {
  const tokens = Array.from(text.matchAll(WORD));
  const hits: Hit[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const word = bare(token[0]);
    if (!PROPER.test(word)) {
      if (/^\p{Ll}/u.test(word)) lower.set(keyOf(word), (lower.get(keyOf(word)) ?? 0) + 1);
      continue;
    }
    const start = token.index;
    let end = start + word.length;
    const monthInName =
      CALENDAR_WORDS.has(word.toLowerCase()) &&
      !!tokens[i + 1] &&
      validWord(bare(tokens[i + 1][0])) &&
      /^\s+$/.test(text.slice(end, tokens[i + 1].index)) &&
      /^(?:January|February|March|April|May|June|July|August|September|October|November|December)$/.test(
        word,
      );
    const titled =
      TITLE.test(word) &&
      !!tokens[i + 1] &&
      /^\.?\s+$/.test(text.slice(end, tokens[i + 1].index)) &&
      validWord(bare(tokens[i + 1][0]));
    if (!monthInName && !titled && !validWord(word)) continue;
    let parts = titled ? 0 : 1;
    while (parts < 3 && tokens[i + 1]) {
      const next = tokens[i + 1];
      if (!(parts === 0 ? /^\.?\s+$/ : /^\s+$/).test(text.slice(end, next.index))) break;
      const nextWord = bare(next[0]);
      if (!validWord(nextWord) || (parts > 0 && TITLE.test(nextWord))) break;
      end = next.index + nextWord.length;
      parts++;
      i++;
    }
    const name = text.slice(start, end);
    const key = keyOf(name);
    if (
      /^(Little|Young|Poor|Old|Dear|Great|Good|Thank) /.test(name) ||
      name.length > 60 ||
      PLURAL_OR_COLLECTIVE_HONORIFIC.test(name) ||
      NON_CHARACTER_NOUNS.has(key) ||
      (/ing$/i.test(word) && word.length >= 5 && !titled)
    )
      continue;
    const before = text.slice(Math.max(0, start - 48), start);
    // Keep the canonical span suffix-free, but read dialogue cues after the
    // suffix. Leave possessives in place for cues such as “Rem-san’s voice”.
    const suffix = tokens[i][0].replace(/[’']s$/i, '').match(HONORIFIC)?.[0];
    const cueStart = end + (suffix?.length ?? 0);
    const after = text.slice(cueStart, cueStart + 42);
    const location = /\b(?:in|into|from|near|towards|through|at|to|of|city called|town called)\s+$/i.test(
      before,
    );
    const cue =
      titled ||
      /\b(?:sister|brother|cousin|friend|son|daughter|uncle|aunt|darling|wife|husband)[, ]+$/i.test(before) ||
      (!location &&
        (/^,? (?:who|came|reached|joined|promised|wrote|brought|became|seemed|wished|believed|loved|offered|exclaimed|seized|returned|died|answered|heard|left|wore|spoke)\b/i.test(
          after,
        ) ||
          INTRO.test(before) ||
          SPEECH.test(after.trimStart()))) ||
      /^[’']s\s+(?:father|mother|sister|brother|son|daughter|eyes|face|hand|voice|hair|smile)\b/i.test(
        after,
      ) ||
      (/(?:hey|oh|listen|welcome|farewell),\s+$/i.test(before) && /^[!?”.,]/.test(after));
    const entry = candidates.get(key) ?? {
      name,
      count: 0,
      cues: 0,
      locations: 0,
      titled,
      honorific: false,
      parts: key.split(' ').slice(titled ? 1 : 0),
    };
    entry.honorific ||= !!suffix;
    entry.count++;
    if (
      /\b(?:in|into|from|near|towards|through|at|visit|visited|across|outside|city called|town called)\s+$/i.test(
        before,
      )
    )
      entry.locations++;
    if (cue) entry.cues++;
    candidates.set(key, entry);
    hits.push({ key, start, end });
  }
  return hits;
}

function resolveNames(candidates: Map<string, Candidate>, lower: Map<string, number>, passages: Passage[]) {
  const owners = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  function own(token: string, name: string) {
    const group = owners.get(token) ?? new Set<string>();
    group.add(name);
    owners.set(token, group);
  }
  function qualified(key: string, c: Candidate) {
    if (c.titled) return true;
    // Repeated geographic contexts are stronger evidence than one coincidental verb.
    if (c.locations >= 2 && c.locations > c.cues * 2) return false;
    return c.count >= 2 && c.cues > 0 && (lower.get(key) ?? 0) <= c.count;
  }
  // Register supported full forms first, regardless of their order in the text.
  for (const [key, c] of candidates) {
    if (c.parts.length < 2) continue;
    const first = c.parts[0],
      last = c.parts[c.parts.length - 1];
    // A stray missing comma must not fuse independently established speakers.
    if (!c.titled && c.parts.every(part => {
      const solo = candidates.get(part);
      return solo && solo.cues > 0 && solo.count > c.count * 2;
    })) continue;
    const supported = c.parts.some((p) => (candidates.get(p)?.cues ?? 0) > 0);
    if (!qualified(key, c) && !(supported && (c.cues || c.count >= 2))) continue;
    const base = candidates.get(c.parts.join(' '));
    const name = c.titled && base ? base.name : c.name;
    names.set(key, name);
    if (base) names.set(c.parts.join(' '), name);
    own(first, name);
    own(last, name);
  }
  // Translations sometimes switch given/family order. Require a supported
  // short Japanese form and both full forms, and reject ambiguous families
  // or two people mentioned together. Keep the earliest spelling.
  const reversals = new Map<string, string>();
  for (const key of names.keys()) {
    const { parts, titled } = candidates.get(key)!;
    if (titled || parts.length !== 2 || parts[0] === parts[1]) continue;
    const reverse = parts[1] + ' ' + parts[0];
    const other = names.get(reverse);
    if (!other || reversals.has(reverse) || !parts.every(p => owners.get(p)?.size === 2)) continue;
    if (!parts.some(p => {
      const solo = candidates.get(p);
      return solo?.honorific && qualified(p, solo);
    })) continue;
    reversals.set(key, reverse);
  }
  if (reversals.size) {
    for (const { hits } of passages) {
      if (!reversals.size) break;
      let keys: Set<string> | undefined;
      for (const { key } of hits) {
        const reverse = reversals.get(key);
        if (!reverse) continue;
        keys ??= new Set(hits.map(hit => hit.key));
        if (keys.has(reverse)) reversals.delete(key);
      }
    }
    for (const [key, reverse] of reversals) {
      const name = names.get(key)!;
      const other = names.get(reverse)!;
      names.set(reverse, name);
      for (const p of candidates.get(key)!.parts) owners.get(p)!.delete(other);
    }
  }
  const titles = new Map<string, number>();
  const maleTitles = new Set<string>();
  for (const c of candidates.values()) {
    if (!c.titled || c.parts.length !== 1) continue;
    const part = c.parts[0];
    // Sir and Mr. are compatible forms of address. Conflicting titles
    // (e.g. Mr. and Mrs.) still block any automatic merge.
    if (/^(Sir|Mr)\b/.test(c.name)) {
      if (maleTitles.has(part)) continue;
      maleTitles.add(part);
    }
    titles.set(part, (titles.get(part) ?? 0) + 1);
  }
  for (const [key, c] of candidates) {
    if (!c.titled || c.parts.length !== 1) continue;
    const part = c.parts[0];
    const single = candidates.get(part);
    const matches = owners.get(part);
    const full = matches?.size === 1 ? Array.from(matches)[0] : undefined;
    let canonical = c.name;
    if (
      full &&
      titles.get(part) === 1 &&
      !TITLE.test(full.split(' ')[0].replace('.', '')) &&
      (!/^(?:Mrs|Madame|Miss|Ms|Mr)\b/.test(c.name) || keyOf(full).startsWith(part + ' ') ||
        (/^Mr\b/.test(c.name) && (candidates.get(keyOf(full))?.count ?? 0) >= 3 &&
          (candidates.get(keyOf(full.split(' ')[0]))?.cues ?? 0) >= 3))
    ) {
      canonical = full;
    } else if (
      !matches &&
      titles.get(part) === 1 &&
      single &&
      qualified(part, single) &&
      c.count < single.count &&
      !/^(Mrs|Madame|Ms)\b/.test(c.name)
    ) {
      canonical = single.name;
    }
    names.set(key, canonical);
    own(part, canonical);
  }
  for (const [key, c] of candidates) {
    if (c.titled || c.parts.length !== 1) continue;
    const matches = owners.get(key);
    const full = matches?.size === 1 ? Array.from(matches)[0] : undefined;
    if (full && !/^(?:Mrs|Madame|Ms)\b/.test(full)) names.set(key, full);
    // Keep independently attested names when there are several possible
    // expansions. Never assign a shared surname to the first family member.
    else if (qualified(key, c)) names.set(key, c.name);
  }
  return names;
}

type IndexedCharacter = TrackedCharacter & { mentionsByChapter: Record<number, number> };
type IndexedEdge = CharacterInteractionEdge & { scenesByChapter: Record<number, number> };

function excerpt(text: string, start: number, end: number) {
  const left = Math.max(0, Math.min(start - 70, text.length - 240));
  if (end - left > 240) return text.slice(start, start + 105) + ' … ' + text.slice(end - 105, end);
  return text.slice(left, left + 240).trim();
}

function buildNetwork(passages: Passage[], names: Map<string, string>) {
  const nodes = new Map<string, IndexedCharacter>();
  const edges = new Map<string, IndexedEdge>();
  for (const { chapter, text, offset, hits } of passages) {
    const seen = new Map<string, Hit>();
    const linked = new Set<string>();
    for (const hit of hits) {
      const name = names.get(hit.key);
      if (!name) continue;
      let node = nodes.get(name);
      if (!node) {
        node = {
          name,
          firstForm: text.slice(hit.start, hit.end),
          totalMentions: 0,
          mentionsByChapter: {},
          chapters: [],
          avatarColor: getAvatarColor(name),
          firstMention: {
            chapterIndex: chapter,
            charOffset: offset + hit.start,
            sentenceSnippet: extractCleanSentence(text, hit.start, hit.end - hit.start),
          },
        };
        nodes.set(name, node);
      }
      if (node.namedIn === undefined && keyOf(name) === hit.key) node.namedIn = chapter;
      node.totalMentions++;
      if (!node.mentionsByChapter[chapter]) node.chapters.push(chapter);
      node.mentionsByChapter[chapter] = (node.mentionsByChapter[chapter] ?? 0) + 1;
      // Only nearby, explicit mentions in the same paragraph. A chapter
      // or two unrelated paragraphs alone are not evidence of a scene.
      for (const [other, prior] of seen) {
        if (name === other || hit.end - prior.start > 360) continue;
        const [source, target] = name < other ? [name, other] : [other, name];
        const key = source + ':::' + target;
        if (linked.has(key)) continue;
        linked.add(key);
        let edge = edges.get(key);
        if (!edge) {
          edge = { source, target, weight: 0, chapters: [], sampleQuotes: [], scenesByChapter: {} };
          edges.set(key, edge);
        }
        edge.weight++;
        if (!edge.scenesByChapter[chapter]) edge.chapters.push(chapter);
        edge.scenesByChapter[chapter] = (edge.scenesByChapter[chapter] ?? 0) + 1;
        if (edge.sampleQuotes.length < 250)
          edge.sampleQuotes.push({ chapterIndex: chapter, offset: offset + prior.start, quote: excerpt(text, prior.start, hit.end) });
      }
      seen.set(name, hit);
    }
  }
  const characters = [...nodes.values()].sort((a, b) => b.totalMentions - a.totalMentions);
  return { characters, edges: [...edges.values()].sort((a, b) => b.weight - a.weight) };
}

// Project before ranking or drawing so later chapters cannot inflate early
// node radii, link strengths, portrait requests or visible evidence.
export function charactersInExcerpt(html: string): TrackedCharacter[] {
  const candidates = new Map<string, Candidate>();
  const lower = new Map<string, number>();
  const passages = paragraphs(html).map((text, offset) => ({
    chapter: 0, offset, text, hits: indexText(text, candidates, lower),
  }));
  return buildNetwork(passages, resolveNames(candidates, lower, passages)).characters;
}

export function networkThrough(data: CharacterNetworkData, chapter: number): CharacterNetworkData {
  const display = new Map<string, string>();
  const characters = data.characters
    .filter((c) => c.firstMention.chapterIndex <= chapter)
    .map((c) => {
      const chapters = c.chapters.filter((i) => i <= chapter);
      const totalMentions = c.mentionsByChapter
        ? chapters.reduce((n, i) => n + c.mentionsByChapter![i], 0)
        : chapters.length;
      const name =
        !c.originalExtractedName && c.firstForm && c.namedIn !== undefined && c.namedIn > chapter
          ? c.firstForm
          : c.name;
      display.set(c.name, name);
      return { ...c, name, chapters, totalMentions };
    })
    .sort(
      (a, b) =>
        b.totalMentions - a.totalMentions ||
        a.firstMention.chapterIndex - b.firstMention.chapterIndex ||
        a.firstMention.charOffset - b.firstMention.charOffset,
    );

  const edges = data.edges
    .flatMap((e) => {
      const source = display.get(e.source),
        target = display.get(e.target);
      if (!source || !target || source === target) return [];
      const chapters = e.chapters.filter((i) => i <= chapter);
      const sampleQuotes = e.sampleQuotes.filter((q) => q.chapterIndex <= chapter);
      const weight = e.scenesByChapter
        ? chapters.reduce((n, i) => n + e.scenesByChapter![i], 0)
        : sampleQuotes.length;
      return weight ? [{ ...e, source, target, chapters, sampleQuotes, weight }] : [];
    })
    .sort((a, b) => b.weight - a.weight);
  return { ...data, characters, edges };
}

const memory = new Map<number, { signature: string; data: CharacterNetworkData }>();
export function clearCharacterNetworkMemoryCache(bookId?: number) {
  if (bookId === undefined) memory.clear();
  else memory.delete(bookId);
}

// Owned by the mounted sidebar. Reuse completed chapters across page turns,
// but resolve names afresh every time and never retain the partial chapter.
export interface StoryScanSession {
  completed?: {
    key: string;
    candidates: Map<string, Candidate>;
    lower: Map<string, number>;
    passages: Passage[];
  };
}

export async function scanBookCharacterNetwork(
  bookId: number,
  totalChapters: number,
  onProgress?: (progress: number) => void,
  revision = '',
  signal?: AbortSignal,
  refresh = false,
  boundary?: StoryBoundary,
  session?: StoryScanSession,
): Promise<CharacterNetworkData> {
  let chapterCount = Math.max(1, totalChapters || 1);
  try {
    const actual = await api.getBookChapterCount(bookId);
    if (Number.isSafeInteger(actual) && actual > 0) chapterCount = actual;
  } catch {
    /* Use the reader's chapter count when metadata is unavailable. */
  }
  // Scope name resolution itself, not just the visible graph, to read text.
  if (boundary) chapterCount = Math.min(chapterCount, boundary.chapter + Number(!!boundary.prefix));
  const signature = JSON.stringify([chapterCount, revision, boundary?.chapter]);
  const key = 'shiori-char-network-v17-' + bookId;
  signal?.throwIfAborted();
  if (!refresh && !boundary?.prefix) {
    let cached = memory.get(bookId);
    if (cached?.signature !== signature) {
      try {
        localStorage.removeItem('shiori-char-network-v16-' + bookId);
        cached = JSON.parse(localStorage.getItem(key) ?? 'null');
      } catch {
        /* Storage may be unavailable. */
      }
    }
    if (
      cached?.signature === signature &&
      Array.isArray(cached.data?.characters) &&
      Array.isArray(cached.data.edges)
    ) {
      onProgress?.(100);
      return cached.data;
    }
  }
  if (refresh && session) session.completed = undefined;
  const sessionKey = JSON.stringify([bookId, revision, boundary?.chapter]);
  const previous = !refresh && boundary?.prefix && session?.completed?.key === sessionKey
    ? session.completed : undefined;
  const candidates = new Map<string, Candidate>();
  if (previous) {
    for (const [name, entry] of previous.candidates) candidates.set(name, { ...entry });
  }
  const lower = new Map<string, number>(previous?.lower);
  const passages: Passage[] = previous ? previous.passages.slice() : [];
  const skippedChapters: number[] = [];
  let lastYield = performance.now();
  for (let chapter = previous ? boundary!.chapter : 0; chapter < chapterCount; chapter++) {
    signal?.throwIfAborted();
    if (session && !previous && chapter === boundary?.chapter && !skippedChapters.length) {
      session.completed = {
        key: sessionKey,
        candidates: new Map(Array.from(candidates, ([name, entry]) => [name, { ...entry }])),
        lower: new Map(lower),
        passages: passages.slice(),
      };
    }
    try {
      const page = boundary?.chapter === chapter
        ? { content: boundary.prefix }
        : await api.getBookChapter(bookId, chapter);
      if (!page || typeof page.content !== 'string') throw new Error('Chapter unavailable');
      let offset = 0;
      for (const text of paragraphs(page.content)) {
        const hits = indexText(text, candidates, lower);
        if (hits.length) passages.push({ text, hits, chapter, offset });
        offset += text.length + 2;
        if (performance.now() - lastYield > 24) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          signal?.throwIfAborted();
          lastYield = performance.now();
        }
      }
    } catch (err) {
      signal?.throwIfAborted();
      skippedChapters.push(chapter);
      logger.warn('[CharacterTracker] Cannot index chapter ' + chapter, err);
    }
    onProgress?.(Math.round((90 * (chapter + 1)) / chapterCount));
  }
  signal?.throwIfAborted();
  const data = { ...buildNetwork(passages, resolveNames(candidates, lower, passages)), chapterCount, skippedChapters };
  if (!skippedChapters.length && !boundary?.prefix) {
    if (memory.size >= 4) memory.delete(memory.keys().next().value!);
    memory.set(bookId, { signature, data });
    try {
      localStorage.setItem(key, JSON.stringify({ signature, data }));
    } catch {
      /* Keep the session copy. */
    }
  }
  onProgress?.(100);
  return data;
}

export async function scanBookCharacters(
  bookId: number,
  totalChapters: number,
  onProgress?: (progress: number) => void,
) {
  return (await scanBookCharacterNetwork(bookId, totalChapters, onProgress)).characters;
}
