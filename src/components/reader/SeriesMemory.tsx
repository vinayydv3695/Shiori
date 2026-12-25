import { CharacterPicker } from './CharacterPicker'
import { ArrowUpRight, BookOpen, ChevronDown, NotebookPen, RotateCcw, Users } from 'lucide-react'
import { CharacterFace } from './CharacterFace'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/tauri'
import { scanBookCharacterNetwork, type CharacterNetworkData } from '@/lib/characterTracker'
import { applyOverridesToNetwork, getHiddenCharacters, visibleCast } from '@/lib/characterOverrideService'
import { earlierVolumes, localEndpoint, recapEvents, relationshipHistory, selectedEvidence,
  seriesCast, visibleEntries, type MemoryEntry, type Volume } from '@/lib/seriesMemory'
import type { StoryBoundary } from '@/lib/storyBoundary'
import { useAIStore } from '@/store/aiStore'
import { executeAICompletion } from '@/lib/ai/aiClient'

const action = 'cast-action'
const field = 'cast-field'
const card = 'cast-card'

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
  online?: boolean
  bookTitle?: string
  current: CharacterNetworkData
  boundary: StoryBoundary
  jump: (chapter: number, name: string, quote?: string) => void
}

function VolumeHistory({ item, here, jump, choose }: {
  item: ReturnType<typeof relationshipHistory>[number]
  here: boolean
  jump: Props['jump']
  choose: (name:string) => void
}) {
  const {volume, events, links} = item
  const [limit, setLimit] = useState(6)
  const [all, showAll] = useState(false)
  const recent = events.slice(-limit).reverse()
  return <details className="cast-card cast-history" open={here}>
    <summary><BookOpen size={16}/>{here ? 'This book' : 'Volume '+volume.index}
      <span>{events.length} {events.length === 1 ? 'passage' : 'passages'}</span><ChevronDown size={15}/></summary>
    {!!links.length && <div className="cast-links">
      <h5><Users size={14}/> Shared scenes</h5>
      <div>{links.slice(0, all ? links.length : 4).map(([name,count]) =>
        <button type="button" key={name} onClick={() => choose(name)}>{name}<b>{count}</b></button>)}
        {links.length > 4 && <button type="button" onClick={() => showAll(!all)}>{all ? 'Show fewer' : '+' + (links.length-4) + ' more'}</button>}
      </div>
    </div>}
    <ol className="cast-passages">
      {recent.map((event,i) => {
        const content = <>
          <span className="cast-kicker">Chapter {event.chapter+1}{event.introduction && ' · First mention'}
            {here && <><span className="sr-only">Go to passage</span><ArrowUpRight size={15}/></>}</span>
          <span className="cast-quote">{event.quote}</span>
        </>
        return <li key={events.length-i}>{here ?
          <button type="button" onClick={() => jump(event.chapter,event.names[0],event.quote)}>{content}</button> :
          <div>{content}</div>}</li>
      })}
    </ol>
    {events.length > limit && <button className={action} type="button" onClick={() => setLimit(n => n+6)}>
      Earlier passages · {events.length-limit} left</button>}
  </details>
}

export function SeriesMemory({id, current, boundary, jump, online = false, bookTitle}: Props) {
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
        setStatus('Set a series and volume in Book details for earlier books.')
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
  function choose(name:string) {
    setFocus(name)
    setAlias('')
    setNote('')
  }
  const active = person && current.characters.find(c => canonical(c.name) === person.name)
  return <section className="cast-series">
    {failed && <p role="alert">Local notes and alias changes could not be stored. Check device storage.</p>}
    {person && <div className="cast-identity">
      <CharacterFace key={person.name} name={active?.name ?? person.name} src={active?.imageUrl}
        bookTitle={active ? bookTitle : history.at(-1)?.volume.title} online={online} />
      <div className="min-w-0 flex-1">
        <span className="cast-kicker">Character history</span>
        <CharacterPicker heading label="Series character" names={people.map(p => p.name)}
          value={person.name} onChange={choose} />
        <p>{person.mentions} mentions · {person.volumes.size} {person.volumes.size === 1 ? 'book' : 'books'}</p>
        {person.forms.size > 1 && <p>Also known as {[...person.forms].filter(n => n!==person.name).join(', ')}</p>}
      </div>
    </div>}
    <div className="cast-series-status">
      <span role="status">{status}</span>
      <button type="button" aria-label="Refresh series" title="Refresh series" onClick={() => { choose(''); setAttempt(n => n+1) }}><RotateCcw size={14}/></button>
    </div>
    {!!prior.length && <>
      <h4>Previously in this series</h4>
      {prior.map(v => <Recap key={v.id} volume={v} />)}
    </>}
    {person && <>
      <details className={card}>
        <summary><NotebookPen size={16}/> My notes and aliases <ChevronDown size={15}/></summary>
        <p className="cast-help">Identical names are grouped. Link alternate spellings here.</p>
        {visible.filter(e => canonical(e.name) === person.name && (!e.alias || canonical(e.alias) === person.name)).map(e =>
          <div className="flex justify-between items-center gap-2" key={entries.indexOf(e)}>
            <span className="min-w-0 whitespace-pre-wrap">{e.alias ? e.alias + ' → ' + e.name : e.note}</span>
            <button className={action} onClick={() => save(entries.filter(x => x !== e))}>{e.alias ? 'Unlink' : 'Remove'}</button>
          </div>)}
        <textarea className={field} aria-label="Personal series note" placeholder={'Note about '+person.name}
          value={note} maxLength={2000} onChange={e => { setFocus(person.name); setNote(e.target.value) }} />
        <button className={action} disabled={!storage || !note.trim()} onClick={() => add({note:note.trim()})}>Save note</button>
        <CharacterPicker label="Alternate character name" names={people.filter(p => p !== person).map(p => p.name)}
          emptyLabel={'Choose another name for '+person.name} value={alias}
          onChange={name => { setFocus(person.name); setAlias(name) }} />
        <button className={action} disabled={!storage || !alias || alias === person.name} onClick={() => add({alias})}>Link alias in series</button>
      </details>
      {history.slice().reverse().map(item => <VolumeHistory key={person.name+'-'+item.volume.id}
        item={item} here={item.volume.id === id} jump={jump} choose={choose}/>)}
    </>}
  </section>
}
