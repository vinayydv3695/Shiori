import { StrictMode } from 'react'
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useLibraryFilter } from '@/hooks/useLibraryFilter'
import { useMangaUpdates } from '@/hooks/useMangaUpdates'
import { useMangaFollowStore } from '@/store/mangaFollowStore'
import { pluginApi } from '@/lib/pluginSources'
import { api } from '@/lib/tauri'

it('loads the initial library once under Strict Mode effect replay', async () => {
  const search = vi.spyOn(api, 'searchBooks').mockResolvedValue({ books: [], total: 0, query: '' })
  const { unmount } = renderHook(() => useLibraryFilter(''), { wrapper: StrictMode })
  expect(search).toHaveBeenCalledTimes(1)
  expect(search.mock.calls[0][0]).toMatchObject({domain: 'books', limit: 50})
  unmount()
  search.mockRestore()
})

it('sleeps without watches, while hidden and offline, then checks only when due', async () => {
  vi.useFakeTimers()
  const chapters = vi.spyOn(pluginApi, 'getChapters').mockResolvedValue([])
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const {unmount} = renderHook(useMangaUpdates)
  try {
    expect(vi.getTimerCount()).toBe(0)
    useMangaFollowStore.getState().update({sourceId:'mangadex', contentId:'a', title:'a', watch:true})
    expect(vi.getTimerCount()).toBe(1)
    hidden.mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    hidden.mockReturnValue(false)
    online.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1500)
    expect(chapters).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(chapters).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
    useMangaFollowStore.setState({series:{}})
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
