import {fireEvent, render, screen} from '@testing-library/react'
import {it, expect, vi} from 'vitest'
import {SeriesMemory} from '@/components/reader/SeriesMemory'
import {api} from '@/lib/tauri'
import {scanBookCharacterNetwork} from '@/lib/characterTracker'

vi.mock('@/lib/tauri', () => ({api: {
  getBook: vi.fn(async (id:number) => ({id,series:'Re:Zero',series_index:id,reading_status:'completed'})),
  getSeriesBooksByName: async () => [1,2,3].map(id => ({id,title:'Volume '+id,series_index:id,file_format:'EPUB',reading_status:'completed'})),
}}))
vi.mock('@/lib/ai/aiClient', () => ({executeAICompletion: vi.fn()}))
vi.mock('@/store/aiStore', () => ({useAIStore: () => false}))
vi.mock('@/lib/characterTracker', () => ({scanBookCharacterNetwork:vi.fn()}))
const data = (name:string) => ({characters:[{
  name, avatarColor:'', totalMentions:2,chapters:[0],
  firstMention:{chapterIndex:0,charOffset:1,sentenceSnippet:name+' arrived.'},
}],edges:[]})

it('scans only the earlier completed book, persists links and notes and hides them on rewind', async () => {
  localStorage.clear()
  vi.mocked(scanBookCharacterNetwork).mockResolvedValue(data('Subaru'))
  const props = {id:2,current:data('Natsuki'),boundary:{chapter:1,prefix:'Read'},jump:vi.fn()}
  const {unmount}=render(<SeriesMemory {...props}/>)
  await screen.findByText(/Vol. 1 · Volume 1/)
  expect(api.getBook).not.toHaveBeenCalledWith(3)
  expect(scanBookCharacterNetwork).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText('Series character'),{target:{value:'Subaru'}})
  fireEvent.change(screen.getByLabelText('Alternate character name'),{target:{value:'Natsuki'}})
  fireEvent.click(screen.getByText('Link alias in series'))
  expect(screen.getByText('Subaru · 2 books')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Personal series note'),{target:{value:'My observation'}})
  fireEvent.click(screen.getByText('Save note'))
  fireEvent.click(screen.getByText('Go to passage'))
  expect(props.jump).toHaveBeenCalledWith(0,'Natsuki','Natsuki arrived.')
  unmount()
  const {rerender} = render(<SeriesMemory {...props}/>)
  await screen.findByText('My observation')
  rerender(<SeriesMemory {...props} boundary={{chapter:1,prefix:'Re'}}/>)
  expect(screen.queryByText('My observation')).toBeNull()
  expect(screen.queryByText('Unlink')).toBeNull()
})
