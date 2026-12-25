import {it, expect} from 'vitest'
import {earlierVolumes, localEndpoint, recapEvents, selectedEvidence, seriesCast, relationshipHistory, visibleEntries, type Volume} from '@/lib/seriesMemory'
import type {Book, SeriesBookItem} from '@/lib/tauri'

function volume(id: number, name: string): Volume {
  return { id, index:id, title: 'Book '+id, data: {
    characters: [name,'Emilia'].map(n => ({name:n, avatarColor:'', totalMentions:3, chapters:[0],
      firstMention:{chapterIndex:0, sentenceSnippet:n+' arrived.',charOffset:1}})),
    edges:[{source:name, target:'Emilia', weight:id, chapters:[1],
      sampleQuotes:[{chapterIndex:1, quote:name+' spoke to Emilia.'}]}],
  }}
}
const prior = volume(1,'Subaru')
const current = volume(2,'Natsuki')
const link = {book:2, chapter:1, offset:5, name:'Subaru', alias:'Natsuki'}

it('uses only earlier completed EPUBs with a known series order', () => {
  const rows = [3, 1, 2, 4, 5, 6, 7].map(id => ({
    id, series_index:id, file_format:'EPUB', reading_status:'completed',
  })) as SeriesBookItem[]
  rows[3].reading_status='reading'
  rows[4].file_format='pdf'
  rows[5].series_index=null
  const book = {id:7, series:'Re:Zero', series_index:7} as Book
  expect(earlierVolumes(book,rows).map(r => r.id)).toEqual([1,2,3])
  expect(earlierVolumes({...book,series_index:undefined},rows)).toEqual([])
  expect(earlierVolumes({...book,series:undefined},rows)).toEqual([])
})

it('respects rewinds, missing volumes and the exact visible prefix for notes and corrections', () => {
  const saved = [link, {...link, book:1}, {...link, book:3}, {...link, chapter:2}]
  expect(visibleEntries(saved,[prior],2,{chapter:1,prefix:'four'})).toEqual([saved[1]])
  expect(visibleEntries(saved,[],2,{chapter:1,prefix:'12345'})).toEqual([link])
})

it('links aliases reversibly and keeps relationship counts and evidence per volume', () => {
  const volumes=[prior,current]
  const cast=seriesCast(volumes,[link])
  expect(cast.people).toHaveLength(2)
  expect(cast.people.find(p => p.name==='Subaru')?.mentions).toBe(6)
  const history=relationshipHistory(volumes,cast.canonical,'Subaru')
  expect(history.map(h=>h.links)).toEqual([[['Emilia',1]],[['Emilia',2]]])
  expect(history[1].events[1].quote).toContain('Natsuki')
  expect(seriesCast(volumes,[]).people).toHaveLength(3)
  expect(seriesCast([current],[link]).canonical('Natsuki')).toBe('Natsuki')
  expect(recapEvents(prior).at(-1)?.quote).toContain('Subaru')
})

it('accepts only loopback servers and references to existing evidence', () => {
  expect(localEndpoint('http://localhost:11434')).toBe(true)
  expect(localEndpoint('http://localhost.example.org')).toBe(false)
  expect(localEndpoint('https://localhost@remote.test')).toBe(false)
  expect(selectedEvidence('[3,1,3]',4)).toEqual([1,3])
  expect(() => selectedEvidence('[0,4]',3)).toThrow()
  expect(() => selectedEvidence('invented plot',4)).toThrow()
})
