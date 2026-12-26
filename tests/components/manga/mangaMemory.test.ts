import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { preloadOnlinePages, clearOnlineImageCache, useUnifiedImageDecode } from '@/components/manga/hooks/useUnifiedImageDecode'
import { imageCache, preloadPages, getMangaPageUrl } from '@/components/manga/hooks/useMangaPreloader'

const { proxy, invoke, source } = vi.hoisted(() => ({
  proxy: vi.fn(), invoke: vi.fn(),
  source: {sourceType:'online', onlineSource:{sourceId:'mangadex',chapterId:'one',pageUrls:['first','second']}},
}))
vi.mock('@/lib/tauri', () => ({ api:{ proxyMangaImage:proxy }, isAndroid:true }))
vi.mock('@/store/mangaReaderStore', () => ({useMangaContentStore: (read: (s:typeof source)=>unknown) => read(source)}))
vi.mock('@tauri-apps/api/core', () => ({invoke, convertFileSrc: (path:string) => path}))

afterEach(() => {
  imageCache.clear()
  clearOnlineImageCache()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('shares a proxy fetch between a prefetch and mounted page and releases the URL on unmount', async () => {
  const createObjectURL = vi.fn(()=>'blob:example')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', {createObjectURL,revokeObjectURL})
  let resolve!: (bytes:Uint8Array)=>void
  proxy.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const warm = preloadOnlinePages('mangadex','one',['first','second'],0)
  const hook = renderHook(() => useUnifiedImageDecode(1))
  expect(proxy).toHaveBeenCalledTimes(1)
  resolve(new Uint8Array([1,2]))
  await warm
  await waitFor(() => expect(hook.result.current.url).toBe('blob:example'))
  clearOnlineImageCache()
  expect(revokeObjectURL).not.toHaveBeenCalled()
  hook.unmount()
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:example')
})

it('ignores stale preloads after a memory purge', async () => {
  let resolve!: (bytes:Uint8Array)=>void
  proxy.mockReturnValueOnce(new Promise(done => { resolve = done })).mockResolvedValue(new Uint8Array([1]))
  const stale = preloadOnlinePages('mangadex','one',['first','second','third'],0)
  clearOnlineImageCache()
  resolve(new Uint8Array([2]))
  await stale
  expect(proxy).toHaveBeenCalledTimes(1)
  await preloadOnlinePages('mangadex','one',['first','second'],0)
  expect(proxy).toHaveBeenCalledTimes(2)
})

it('uses one Android preload worker and drops pages skipped by rapid scrolling', async () => {
  let finish!: (url:string)=>void
  invoke.mockReturnValueOnce(new Promise(done => { finish = done })).mockResolvedValue('later')
  preloadPages(2,[1,2,3],0)
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  preloadPages(2,[20,21],0)
  const visible = getMangaPageUrl(2,1,0)
  finish('first')
  expect(await visible).toBe('first')
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3))
  expect(invoke.mock.calls.map(([,arg])=>arg.pageIndex)).toEqual([1,20,21])
})
