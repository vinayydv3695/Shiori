import { CharacterPicker } from './CharacterPicker'
import { CharacterFace } from './CharacterFace';
import { useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { CharacterNetworkData } from '@/lib/characterTracker';
import { familyLinks, storyTimeline } from '@/lib/storyEvidence';

type Jump = (chapter: number, name: string, snippet?: string) => void;
const control =
  'w-full rounded-xl border border-[var(--ui-border)] bg-[var(--bg-elevated)] text-[var(--text-primary)] p-2 text-xs';
const accent = 'text-[var(--ui-focus)] font-semibold';

export function StoryExplorer({
  data,
  mode,
  jump, online = true, bookTitle,
}: {
  online?: boolean;
  bookTitle?: string;
  data: CharacterNetworkData;
  mode: 'timeline' | 'family';
  jump: Jump;
}) {
  const [filter, select] = useState('');
  const [limit, expand] = useState(20);
  const events = useMemo(() => (mode === 'timeline' ? storyTimeline(data) : []), [data, mode]);
  const links = useMemo(() => (mode === 'family' ? familyLinks(data) : []), [data, mode]);
  const names =
    mode === 'family'
      ? [...new Set(links.flatMap((l) => [l.from, l.to]))]
      : data.characters.map((c) => c.name);
  const focused = names.includes(filter) ? filter : mode === 'family' ? names[0] : '';
  const visible = events.filter((event) => !focused || event.names.includes(focused)).reverse();
  const relatives = links
    .filter((l) => l.from === focused || l.to === focused)
    .map((l) => ({
      ...l,
      name: l.from === focused ? l.to : l.from,
      role:
        l.kind === 'parent'
          ? l.from === focused
            ? 'Child'
            : 'Parent'
          : l.kind === 'sibling'
            ? 'Sibling'
            : 'Spouse',
    }));
  if (!names.length)
    return (
      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
        {mode === 'family'
          ? 'No named family ties yet. The tree needs a passage that states how two people are related.'
          : 'No character appearances yet.'}
      </p>
    );
  return (
    <div className="cast-explorer space-y-3 text-xs text-[var(--text-primary)]">
      <CharacterPicker label="Focus on a character" names={names} value={focused}
        emptyLabel={mode === 'timeline' ? 'All characters' : undefined}
        onChange={name => { select(name); expand(20); }} />
      {mode === 'timeline' ? (
        <>
          <p className="text-[var(--text-secondary)]">First appearances and shared passages, newest first.</p>
          <ol className="ml-1 border-l border-[var(--ui-border)] pl-3 space-y-3">
            {visible.slice(0, limit).map((event, i) => (
              <li key={i} className="relative">
                <span className="absolute -left-[16px] top-3 size-1.5 rounded-full bg-[var(--ui-focus)]" />
                <button
                  className={control + ' text-left space-y-1.5 hover:border-[var(--ui-focus)]'}
                  onClick={() => jump(event.chapter, focused || event.names[0], event.quote)}
                >
                  <span className={accent + ' flex items-center justify-between'}>
                    Ch. {event.chapter + 1} · {event.introduction ? 'First mention' : 'Shared passage'}
                    <ArrowUpRight size={13} />
                  </span>
                  <strong className="block">{event.names.join(' · ')}</strong>
                  <span className="cast-quote">
                    {event.quote}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {visible.length > limit && (
            <button className={control} onClick={() => expand(limit + 20)}>
              Earlier passages
            </button>
          )}
        </>
      ) : (
        <>
          <p className="text-[var(--text-secondary)]">
            Possible family ties from the text. Select a relative to follow their branch.
          </p>
          {['Parent', 'Focus', 'Sibling', 'Spouse', 'Child'].map((role) => {
            if (role === 'Focus')
              return (
                <div
                  key={role}
                  className="mx-auto w-fit flex flex-col items-center gap-2 font-semibold"
                >
                  <CharacterFace key={focused} name={focused} online={online} bookTitle={bookTitle}/>
                  {focused}
                </div>
              );
            const group = relatives.filter((r) => r.role === role);
            if (!group.length) return null;
            return (
              <div key={role} className="space-y-2">
                <div className="h-3 w-px mx-auto bg-[var(--ui-border)]" />
                {group.map((r) => (
                  <div key={r.name} className={control}>
                    <button className={accent + ' flex items-center gap-2 w-full text-left py-1'} onClick={() => select(r.name)}>
                      <CharacterFace name={r.name} online={online} bookTitle={bookTitle}/>
                      {role} · {r.name} →
                    </button>
                    <button
                      className="text-left leading-relaxed text-[var(--text-secondary)]"
                      onClick={() => jump(r.chapter, r.name, r.quote)}
                    >
                      <span className="cast-quote">{r.quote}</span>
                      <span className={'block mt-1 ' + accent}>Read chapter {r.chapter + 1} ↗</span>
                    </button>
                  </div>
                ))}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
