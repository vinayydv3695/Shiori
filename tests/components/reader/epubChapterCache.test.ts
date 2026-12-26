import { beforeEach, expect, it, vi } from 'vitest'
import { clearProcessedChapterCache, loadProcessedChapter } from '@/components/reader/epubChapterCache'

const { fetchChapter, processHtml } = vi.hoisted(() => ({
  fetchChapter: vi.fn(), processHtml: vi.fn(async (_id: number, html: string) => html),
}))
vi.mock('@/lib/tauri', () => ({ isAndroid: true, api: { getBookChapter: fetchChapter } }))
vi.mock('@/components/reader/epubProcessing', () => ({
  processEpubHtml: processHtml,
  applySearchHighlight: (html: string, term: string) => html + ':' + term,
}))

beforeEach(() => {
  clearProcessedChapterCache()
  vi.clearAllMocks()
  fetchChapter.mockResolvedValue({ content: 'page' })
})

it('shares a single fetch and processing pass across simultaneous searches', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => loadProcessedChapter(1, 2, String(i))))
  expect(results[8].content).toBe('page:8')
  expect((await loadProcessedChapter(1, 2)).content).toBe('page')
  expect(fetchChapter).toHaveBeenCalledTimes(1)
  expect(processHtml).toHaveBeenCalledTimes(1)
})

it('cannot repopulate a cleared cache with late results for the same book', async () => {
  let finish!: (value: {content: string}) => void
  fetchChapter.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const stale = loadProcessedChapter(1, 0, 'query')
  clearProcessedChapterCache(1)
  await loadProcessedChapter(1, 0)
  finish({ content: 'outdated' })
  await stale
  expect((await loadProcessedChapter(1, 0, 'query')).content).toBe('page:query')
  expect(fetchChapter).toHaveBeenCalledTimes(2)
})

it('retries after errors and empty chapters', async () => {
  fetchChapter.mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce({content: ''})
  await expect(loadProcessedChapter(1, 0)).rejects.toThrow('busy')
  await loadProcessedChapter(1, 0)
  expect((await loadProcessedChapter(1, 0)).content).toBe('page')
})

it('evicts old Android chapters and skips oversized entries', async () => {
  for (const i of [0,1,2,3,0]) await loadProcessedChapter(1, i)
  expect(fetchChapter).toHaveBeenCalledTimes(5)
  fetchChapter.mockResolvedValueOnce({content:'x'.repeat(4 * 1024 * 1024 + 1)})
  await loadProcessedChapter(1, 4)
  expect((await loadProcessedChapter(1, 4)).content).toBe('page')
})
