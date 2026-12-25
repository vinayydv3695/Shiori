import type { Book, SeriesBookItem } from './tauri'
import type { CharacterNetworkData } from './characterTracker'
import type { StoryBoundary } from './storyBoundary'
import { storyTimeline } from './storyEvidence'

export interface Volume {
  id: number
  index: number
  title: string
  data: CharacterNetworkData
}

export function earlierVolumes(book: Book, rows: SeriesBookItem[]) {
  const index = book.series_index
  if (!book.series?.trim() || index == null || !Number.isFinite(index)) return []
  return rows.filter(row => row.id !== book.id && row.reading_status === 'completed' &&
    row.series_index != null && Number.isFinite(row.series_index) && row.series_index < index &&
    row.file_format.toLowerCase() === 'epub').sort((a,b) => a.series_index! - b.series_index!)
}

export interface MemoryEntry {
  book: number
  chapter: number
  offset: number
  name: string
  alias?: string
  note?: string
}

// Never reveal a correction made later on a reread, even inside a chapter.
export function visibleEntries(entries: MemoryEntry[], previous: Volume[], id: number, at: StoryBoundary) {
  const finished = new Set(previous.map(v => v.id))
  return entries.filter(e => finished.has(e.book) || (e.book === id &&
    (e.chapter < at.chapter || (e.chapter === at.chapter && e.offset <= at.prefix.length))))
}

export const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase()

export function seriesCast(volumes: Volume[], entries: MemoryEntry[]) {
  const names = new Map<string,string>()
  for (const v of volumes) for (const c of v.data.characters) names.set(nameKey(c.name), c.name)
  const groups = new Map([...names.keys()].map(key => [key, key]))
  // Only explicit reader links join different names. Rebuild to support undo.
  for (const e of entries) {
    if (!e.alias) continue
    const from = groups.get(nameKey(e.alias))
    const to = groups.get(nameKey(e.name))
    if (!from || !to || from === to) continue
    for (const [key, group] of groups) if (group === from) groups.set(key, to)
  }
  const canonical = (name: string) => names.get(groups.get(nameKey(name)) ?? '') ?? name
  const people = new Map<string, {name: string, forms: Set<string>, volumes: Set<number>, mentions: number}>()
  for (const v of volumes) for (const c of v.data.characters) {
    const name = canonical(c.name)
    const person = people.get(name) ?? {name, forms: new Set<string>(), volumes: new Set<number>(), mentions: 0}
    person.forms.add(c.name)
    person.volumes.add(v.id)
    person.mentions += c.totalMentions
    people.set(name, person)
  }
  return { canonical, people: [...people.values()].sort((a,b) =>
    b.volumes.size - a.volumes.size || b.mentions - a.mentions || a.name.localeCompare(b.name)) }
}

export function relationshipHistory(volumes: Volume[], canonical: (s: string) => string, selected: string) {
  return volumes.flatMap(volume => {
    const links = new Map<string, number>()
    for (const edge of volume.data.edges) {
      const a = canonical(edge.source), b = canonical(edge.target)
      if (a === b || (a !== selected && b !== selected)) continue
      const other = a === selected ? b : a
      links.set(other, (links.get(other) ?? 0) + edge.weight)
    }
    const events = storyTimeline(volume.data).filter(event => event.names.some(n => canonical(n) === selected))
    return events.length ? [{ volume, events, links: [...links].sort((a,b) => b[1] - a[1]) }] : []
  })
}

export function recapEvents(volume: Volume) {
  const events = storyTimeline(volume.data).filter(e => e.quote.trim())
  const scenes = events.filter(e => !e.introduction)
  const pool = scenes.length >= 3 ? scenes : events
  if (pool.length <= 6) return pool
  return Array.from({length: 6}, (_, i) => pool[Math.round(i * (pool.length - 1) / 5)])
}

export function localEndpoint(url: string) {
  try {
    const u = new URL(url)
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch { return false }
}

// A model can select evidence, never inject its own prose or invented facts.
export function selectedEvidence(text: string, count: number): number[] {
  const ids: unknown = JSON.parse(text)
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isInteger(id) || id < 1 || id > count))
    throw new Error('Invalid evidence selection')
  return [...new Set<number>(ids)].slice(0,3).sort((a,b) => a-b)
}
