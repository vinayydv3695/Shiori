import { expect, it, vi } from 'vitest'
import { initLowMemoryHandler, registerMemoryCache } from '@/lib/lowMemory'

const clearRendererCache = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/tauri', () => ({ api: { clearRendererCache } }))

it('purges loaded caches synchronously, tolerates errors and detaches on cleanup', () => {
  const clear = vi.fn()
  registerMemoryCache('broken', () => { throw new Error() })
  registerMemoryCache('loaded', clear)
  const stop = initLowMemoryHandler()
  window.dispatchEvent(new Event('shiori-low-memory'))
  stop()
  window.dispatchEvent(new Event('shiori-low-memory'))
  expect(clear).toHaveBeenCalledTimes(1)
  expect(clearRendererCache).toHaveBeenCalledTimes(1)
})
