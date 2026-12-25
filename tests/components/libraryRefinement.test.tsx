import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LibraryMatches } from '@/components/library/LibraryMatches'
import { OpenSearchResult } from '@/components/library/openSearchResult'
import { DailyGoal } from '@/components/home/DailyGoal'
import { CreateShelfDialog } from '@/components/shelves/CreateShelfDialog'
import { groupBooksBySeries, tryExtractSeries } from '@/hooks/useGroupedLibrary'
import { api, type Book } from '@/lib/tauri'

vi.mock('@/lib/tauri', () => ({ api: {
  searchBooks: vi.fn(), searchAnnotationsGlobal: vi.fn(), searchShelfNames: vi.fn(),
  getDailyReadingStats: vi.fn(), previewSmartShelf: vi.fn(), createShelf: vi.fn(),
} }))
vi.mock('@/store/preferencesStore', () => ({
  usePreferencesStore: (select: (state: { preferences: { dailyReadingGoalMinutes: number } }) => number) => select({ preferences: { dailyReadingGoalMinutes: 25 } }),
}))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('keeps library order and groups numbered volumes without grouping years or digits in a title', () => {
  expect(tryExtractSeries('Summer 2024')).toBeNull()
  expect(tryExtractSeries('Catch 22 and other stories')).toBeNull()
  const mixed = groupBooksBySeries([
    { title: 'Standalone' }, { title: 'Re Zero Vol. 12' }, { title: 're zero Book 2' },
    { title: 'Summer 2024' }, { title: 'Summer 2025' },
  ] as Book[], true)
  expect(mixed.map(item => item.data.title)).toEqual(['Standalone', 'Re Zero', 'Summer 2024', 'Summer 2025'])
  expect(mixed[1].type === 'series' && mixed[1].data.books[0].title).toBe('re zero Book 2')
})

it('displays only the current local day against the configured target', async () => {
  const now = new Date()
  const date = new Date(now.getTime() - now.getTimezoneOffset()*60000).toISOString().slice(0,10)
  vi.mocked(api.getDailyReadingStats).mockResolvedValue([
    { date: '2000-02-01', total_seconds: 7000 }, { date, total_seconds: 752 },
  ] as Awaited<ReturnType<typeof api.getDailyReadingStats>>)
  render(<DailyGoal />)
  await screen.findByText('12 / 25 min')
})

it('finds authors, shelves and notes, and opens the exact annotation', async () => {
  vi.mocked(api.searchBooks).mockResolvedValue({ books: [{ id: 42, title: 'Book', authors: [{ name: 'Jane' }] } as Book], total: 1, query: 'Jane' })
  vi.mocked(api.searchShelfNames).mockResolvedValue([{ id: 2, name: 'Jane Austen' }] as Awaited<ReturnType<typeof api.searchShelfNames>>)
  vi.mocked(api.searchAnnotationsGlobal).mockResolvedValue([{
    book_title: 'Book', book_author: 'Jane', annotation: { bookId: 42, id: 7, noteContent: 'Jane writes', location: 'ch1', cfiRange: 'epubcfi(/6/2)' },
  }] as Awaited<ReturnType<typeof api.searchAnnotationsGlobal>>)
  const open = vi.fn()
  render(<OpenSearchResult.Provider value={open}><LibraryMatches value="Jane" dismiss={vi.fn()} /></OpenSearchResult.Provider>)
  await screen.findByText('Jane Austen')
  screen.getByText('Jane')
  fireEvent.click(screen.getByText('Jane writes'))
  expect(open).toHaveBeenCalledWith(42, 'epubcfi(/6/2)', 7)
})

it('previews and persists a dynamic shelf rule', async () => {
  vi.mocked(api.previewSmartShelf).mockResolvedValue(7)
  vi.mocked(api.createShelf).mockResolvedValue({ id: 5 } as Awaited<ReturnType<typeof api.createShelf>>)
  render(<CreateShelfDialog open onOpenChange={vi.fn()} />)
  fireEvent.change(screen.getByPlaceholderText('e.g. Favorites, Science Fiction'), {target: {value: 'In progress'}})
  const option = screen.getByText('Currently reading') as HTMLOptionElement
  fireEvent.change(screen.getByRole('combobox'), {target: {value: option.value}})
  await screen.findByText(/7 matching items/)
  fireEvent.submit(option.closest('form')!)
  await waitFor(() => expect(api.createShelf).toHaveBeenCalledWith(expect.objectContaining({
    name: 'In progress', is_smart: true, smart_rules: option.value,
  })))
})
