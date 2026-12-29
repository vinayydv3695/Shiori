import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OnlineSearchHeader } from '@/components/online/OnlineSearchHeader'

const primary = vi.hoisted(() => vi.fn())
vi.mock('@/store/sourceStore', () => ({
  useSourceStore: (select: Function) => select({
    primarySourceByKind: { books: 'libgen', manga: 'mangadex' },
    setPrimarySource: primary,
    sources: [
      { id: 'libgen', name: 'LibGen', kind: 'books', enabled: true, implemented: true },
      { id: 'mangadex', name: 'MangaDex', kind: 'manga', enabled: true, implemented: true },
    ],
  }),
}))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => true }))
vi.mock('@/lib/tauri', () => ({ isAndroid: true }))
vi.mock('@/store/preferencesStore', () => ({ usePreferencesStore: (select: Function) => select({ preferences: { preferredContentType: 'both' } }) }))
vi.mock('@/store/uiStore', () => ({ useUIStore: (select: Function) => select({ setCurrentView: vi.fn() }) }))
vi.mock('@/components/online/SourceStatus', () => ({ SourceStatus: () => null }))
vi.mock('@/components/online/DownloadQueuePanel', () => ({ DownloadsButton: () => null }))
afterEach(cleanup)

const props = { loading: false, searchValue: '', onSearchValueChange: vi.fn(), onSubmit: vi.fn(), hasFilters: false, onFilters: vi.fn() }

it('uses the actual book query scope even when a different primary source is saved', () => {
  const onChange = vi.fn()
  render(<OnlineSearchHeader {...props} kind="books" bookScope={{ value: 'all', labels: { libgen: 'LibGen' }, onChange }} />)
  expect(screen.queryByText('LibGen')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'All sources' }))
  fireEvent.click(screen.getByRole('button', { name: /LibGen/ }))
  expect(onChange).toHaveBeenCalledWith('libgen')
  expect(primary).not.toHaveBeenCalled()
})

it('exposes active manga filters and keeps search accessible when loading', () => {
  render(<OnlineSearchHeader {...props} kind="manga" loading hasFilters searchValue="Dune" />)
  expect(screen.getByLabelText('Filters active')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
  expect(props.onFilters).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(props.onSearchValueChange).toHaveBeenCalledWith('')
})
