import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { OnlineMangaDetailView } from '@/components/online/OnlineMangaDetailView'
import { nextChapter, seriesKey, useMangaFollowStore } from '@/store/mangaFollowStore'
import { checkMangaUpdates } from '@/hooks/useMangaUpdates'
import { useToastStore } from '@/store/toastStore'
import { pluginApi } from '@/lib/pluginSources'
import { retryTransfer, sourceMessage } from '@/lib/onlineReliability'
import { invoke } from '@tauri-apps/api/core'
import { fetchGutenbergBooks } from '@/online-books/gutenberg/api'

const platform = vi.hoisted(() => ({ android: false }))
vi.mock('@/lib/tauri', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/tauri')>(),
  get isAndroid() { return platform.android },
}))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))

const item = { sourceId: 'mangadex', contentId: 'series1', title: 'Example' }
const chapters = ['2', '?', '0', '0.5', '0.5'].map((chapter, i) => ({
  id: String(i), chapter, title: 'Example ' + i, volume: '1', originalChapter: {}, sourceType: 'mangadex' as const,
}))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  useMangaFollowStore.setState({ series: {} })
  platform.android = false
})

describe('Online reading', () => {
  it.each([true, false])('shows per-series opt-ins and offline count (Android layout %s)', android => {
    platform.android = android
    render(<TooltipProvider><OnlineMangaDetailView {...item} chaptersLoading={false} chaptersError={null}
      onBack={vi.fn()} onReadChapter={vi.fn()} unifiedChapters={chapters} chapterDownloadStatus={{ '2': 'done' }} /></TooltipProvider>)
    expect(screen.getByText('1 available offline')).toBeInTheDocument()
    const watch = screen.getByLabelText('Notify about updates')
    expect(watch).not.toBeChecked()
    fireEvent.click(watch)
    fireEvent.click(screen.getByLabelText('Download next chapter when reading'))
    expect(useMangaFollowStore.getState().series[seriesKey('mangadex', 'series1')])
      .toMatchObject({ watch: true, latest: 2, autoNext: true })
  })
  it('orders chapter zero, decimals and duplicate translations independently of listing order', () => {
    expect(nextChapter(chapters, chapters[2])).toBe(chapters[3])
    expect(nextChapter(chapters, chapters[3])).toBe(chapters[0])
    expect(nextChapter(chapters, chapters[0])).toBeUndefined()
    expect(nextChapter(chapters, chapters[1])).toBeUndefined()
  })
  it('only checks followed series and reports each new number once', async () => {
    const get = vi.spyOn(pluginApi, 'getChapters').mockResolvedValue([{ id: '3', number: 3, title: 'Example' }])
    const toast = vi.spyOn(useToastStore.getState(), 'addToast').mockImplementation(() => {})
    const store = useMangaFollowStore.getState()
    store.update({ ...item, watch: false })
    await checkMangaUpdates()
    expect(get).not.toHaveBeenCalled()
    store.update({ ...item, watch: true, latest: 2 })
    await checkMangaUpdates()
    await checkMangaUpdates()
    expect(get).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledTimes(1)
  })
  it('uses the native Gutenberg fallback on network failure but never on cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')))
    vi.mocked(invoke).mockResolvedValue({results: [{id: 35}]})
    await fetchGutenbergBooks('fallback sample')
    expect(invoke).toHaveBeenCalledWith('search_gutenberg_catalog', {query: 'fallback sample', page: 1})
    const controller = new AbortController()
    controller.abort()
    await expect(fetchGutenbergBooks('aborted sample', 1, undefined, controller.signal)).rejects.toThrow()
    expect(invoke).toHaveBeenCalledTimes(1)
  })
  it('retries a transient failure once and hides raw network errors', async () => {
    vi.useFakeTimers()
    const call = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue('book')
    const result = retryTransfer(call)
    await vi.advanceTimersByTimeAsync(1250)
    expect(await result).toEqual('book')
    expect(call).toHaveBeenCalledTimes(2)
    expect(sourceMessage('error sending request for url https://example.org')).not.toContain('https')
  })
  it.each(['Cancelled','403 verification required','429 rate limit'])('does not retry %s', async message => {
    const call = vi.fn().mockRejectedValue(new Error(message))
    await expect(retryTransfer(call)).rejects.toThrow(message)
    expect(call).toHaveBeenCalledTimes(1)
  })
})
