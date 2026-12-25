import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/tauri'
import { scanBookCharacterNetwork, type CharacterNetworkData } from '@/lib/characterTracker'
import { applyOverridesToNetwork, getHiddenCharacters, visibleCast } from '@/lib/characterOverrideService'
import { earlierVolumes, localEndpoint, recapEvents, relationshipHistory, selectedEvidence,
  seriesCast, visibleEntries, type MemoryEntry, type Volume } from '@/lib/seriesMemory'
import type { StoryBoundary } from '@/lib/storyBoundary'
import { useAIStore } from '@/store/aiStore'
import { executeAICompletion } from '@/lib/ai/aiClient'

const action = 'rounded-lg px-3 py-2 bg-[var(--bg-secondary)] text-[var(--ui-focus)] font-semibold disabled:opacity-50'
const field = 'w-full rounded-lg p-2 bg-[var(--bg-secondary)] text-[var(--text-primary)] border border-[var(--ui-border)]'
const card = 'space-y-2 rounded-xl p-3 bg-[var(--bg-elevated)] border border-[var(--ui-border)]'

function Recap({ volume }: { volume: Volume }) {
  const events = useMemo(() => recapEvents(volume), [volume])
  const enabled = useAIStore(s => s.enabled && s.activeProvider === 'ollama' && localEndpoint(s.ollamaBaseUrl))
  const [selection, select] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  async function highlights() {
    const ai = useAIStore.getState()
    if (!ai.enabled || ai.activeProvider !== 'ollama' || !localEndpoint(ai.ollamaBaseUrl)) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(false)
    try {
      const result = await executeAICompletion({
        provider: 'ollama', baseUrl: ai.ollamaBaseUrl, model: ai.selectedModels.ollama, temperature: 0,
      }, [{role: 'user', content: 'Select three key story passages. Return only a JSON array of their numeric IDs.\n' +
        events.map((event,i) => (i+1) + '. ' + event.quote.slice(0,500)).join('\n')}],
        {signal: controller.signal, maxTokens: 64}, true)
      select(selectedEvidence(result, events.length))
    } catch { setError(true) }
    finally { setBusy(false) }
  }
  return <details className={card}>
    <summary className="cursor-pointer font-semibold">Vol. {volume.index} · {volume.title}</summary>
    <p>{volume.data.characters.slice(0,5).map(c => c.name).join(' · ') || 'No characters detected.'}</p>
    {enabled && events.length > 3 && <button className={action} disabled={busy}
      onClick={selection.length ? () => select([]) : highlights}>
      {busy ? 'Selecting…' : selection.length ? 'Show all passages' : 'Pick highlights with local Ollama'}
    </button>}
    {error && <p role="status">Local selection failed. All passages are still available.</p>}
    {events.map((event,i) => (!selection.length || selection.includes(i+1)) &&
      <p key={i} className="leading-relaxed"><strong>Ch. {event.chapter+1}</strong> · {event.quote}</p>)}
  </details>
}

interface Props {
  id: number
  current: CharacterNetworkData
  boundary: StoryBoundary
  jump: (chapter: number, name: string, quote?: string) => void
}

export function SeriesMemory({id, current, boundary, jump}: Props) {
  const [prior, setPrior] = useState<Volume[]>([])
  const [status, setStatus] = useState('Checking your series…')
  const [attempt, setAttempt] = useState(0)
  const [storage, setStorage] = useState('')
  const [entries, setEntries] = useState<MemoryEntry[]>([])
  const [failed, setFailed] = useState(false)
  const [focus, setFocus] = useState('')
  const [alias, setAlias] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      setPrior([])
      setStatus('Checking your series…')
      const book = await api.getBook(id)
      if (signal.aborted) return
      const key = 'shiori-series-memory-v1:' + JSON.stringify(book.series?.trim() ? ['series',book.series] : ['book', book.uuid || id])
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
        if (!Array.isArray(saved) || saved.some(e => !e || typeof e.name !== 'string' ||
          (e.alias != null && typeof e.alias !== 'string') || (e.note != null && typeof e.note !== 'string'))) throw Error()
        setEntries(saved)
        setStorage(key)
      } catch { setFailed(true) }
      if (!book.series?.trim() || book.series_index == null) {
        setStatus('Add a series and volume number in book details to include earlier books.')
        return
      }
      const rows = earlierVolumes(book, await api.getSeriesBooksByName(book.series))
      let missed = 0
      const volumes: Volume[] = []
      for (const [position,row] of rows.entries()) {
        if (signal.aborted) return
        setStatus('Reading volume ' + row.series_index + ' · ' + (position + 1) + ' of ' + rows.length)
        try {
          const previous = await api.getBook(row.id)
          if (signal.aborted) return
          if (previous.in_trash || previous.series !== book.series || previous.series_index !== row.series_index ||
              previous.reading_status !== 'completed') { missed++; continue }
          const revision = JSON.stringify([previous.uuid, previous.file_hash || previous.modified_date, previous.file_size])
          const raw = await scanBookCharacterNetwork(row.id, 1, undefined, revision, signal, attempt > 0)
          if (signal.aborted) return
          if (raw.skippedChapters?.length) missed++
          const data = visibleCast(applyOverridesToNetwork(row.id, raw), getHiddenCharacters(row.id))
          volumes.push({id: row.id, index: row.series_index!, title: row.title, data})
        } catch { missed++ }
      }
      if (signal.aborted) return
      setPrior(volumes)
      setStatus(rows.length ? book.series + ' · ' + volumes.length + ' earlier volumes' +
        (missed ? ' · ' + missed + ' incomplete' : '') : 'No earlier EPUBs marked completed in this series.')
    }
    load().catch(() => { if (!signal.aborted) setStatus('Could not load this series. Try refreshing.') })
    return () => controller.abort()
  }, [id, attempt])

  const volumes = useMemo(() => [...prior, {id, title: 'This book', index: 0, data: current}], [prior,id,current])
  const visible = useMemo(() => visibleEntries(entries, prior, id, boundary), [entries, prior, id, boundary])
  const {canonical, people} = useMemo(() => seriesCast(volumes, visible), [visible, volumes])
  const person = people.find(p => p.name === canonical(focus)) ?? people[0]
  const history = useMemo(() => person ? relationshipHistory(volumes,canonical,person.name) : [], [volumes,canonical,person])
  function save(next: MemoryEntry[]) {
    try {
      if (!storage) return
      localStorage.setItem(storage, JSON.stringify(next))
      setEntries(next)
      setFailed(false)
      setAlias('')
      setNote('')
    } catch { setFailed(true) }
  }
  function add(value: {note: string} | {alias: string}) {
    if (!person) return
    save([...entries, {book:id, chapter:boundary.chapter, offset:boundary.prefix.length, name:person.name, ...value}])
  }
  return <section className="space-y-3 text-xs text-[var(--text-primary)] break-words">
    <div className="flex items-center justify-between gap-2">
      <span role="status">{status}</span>
      <button className={action} onClick={() => { setFocus(''); setAlias(''); setNote(''); setAttempt(n => n+1) }}>Refresh</button>
    </div>
    {!!prior.length && <>
      <h4 className="font-semibold text-sm">Previously in this series</h4>
      {prior.map(v => <Recap key={v.id} volume={v} />)}
    </>}
    {failed && <p role="alert">Local notes and alias changes could not be stored. Check device storage.</p>}
    {person && <>
      <h4 className="font-semibold text-sm">Character history</h4>
      <select className={field} aria-label="Series character" value={person.name}
        onChange={e => { setFocus(e.target.value); setAlias(''); setNote('') }}>
        {people.map(p => <option key={p.name} value={p.name}>{p.name} · {p.volumes.size} {p.volumes.size === 1 ? 'book' : 'books'}</option>)}
      </select>
      <p>{[...person.forms].join(' / ')} · {person.mentions} mentions</p>
      <p className="text-[var(--text-secondary)]">Identical names are grouped. Shared passages suggest a connection, not its meaning.</p>
      {history.map(({volume, events, links}) => <details key={volume.id} className={card}>
        <summary className="cursor-pointer font-semibold">{volume.id === id ? 'This book' : 'Vol. '+volume.index} · {events.length} passages</summary>
        {!!links.length && <p>Shared scenes · {links.map(([name,count]) => name+' ×'+count).join(' · ')}</p>}
        {events.map((event,i) => <div key={i} className="leading-relaxed">
          <strong>Ch. {event.chapter+1}</strong> · {event.quote}
          {volume.id === id && <button className={action} onClick={() => jump(event.chapter,event.names[0],event.quote)}>Go to passage</button>}
        </div>)}
      </details>)}
      <div className={card}>
        <h4 className="font-semibold">My notes and aliases</h4>
        {visible.filter(e => canonical(e.name) === person.name && (!e.alias || canonical(e.alias) === person.name)).map(e =>
          <div className="flex justify-between items-center gap-2" key={entries.indexOf(e)}>
            <span className="min-w-0 whitespace-pre-wrap">{e.alias ? e.alias + ' → ' + e.name : e.note}</span>
            <button className={action} onClick={() => save(entries.filter(x => x !== e))}>{e.alias ? 'Unlink' : 'Remove'}</button>
          </div>)}
        <textarea className={field} aria-label="Personal series note" placeholder={'Note about '+person.name}
          value={note} maxLength={2000} onChange={e => { setFocus(person.name); setNote(e.target.value) }} />
        <button className={action} disabled={!storage || !note.trim()} onClick={() => add({note:note.trim()})}>Save note</button>
        <select className={field} aria-label="Alternate character name" value={alias} onChange={e => { setFocus(person.name); setAlias(e.target.value) }}>
          <option value="">Choose another name for {person.name}</option>
          {people.filter(p => p !== person).map(p => <option key={p.name}>{p.name}</option>)}
        </select>
        <button className={action} disabled={!storage || !alias || alias === person.name} onClick={() => add({alias})}>Link alias in series</button>
      </div>
    </>}
  </section>
}
