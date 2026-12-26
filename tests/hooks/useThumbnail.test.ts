import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useThumbnail } from '@/hooks/useThumbnail'

const getThumbnail = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tauri', () => ({ api: { getThumbnail } }))
vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => 'asset:' + path }))

it('shares thumbnail requests and clears the old image when a book changes', async () => {
  getThumbnail.mockResolvedValueOnce('first').mockResolvedValueOnce(null)
  const { result, rerender } = renderHook(({ id }) => [useThumbnail(id), useThumbnail(id)],
    { initialProps: { id: 1 as number | undefined } })
  await waitFor(() => expect(result.current).toEqual(['asset:first', 'asset:first']))
  expect(getThumbnail).toHaveBeenCalledTimes(1)
  rerender({id: 2})
  expect(result.current).toEqual([null, null])
  rerender({id: undefined})
  expect(result.current).toEqual([null, null])
})

it('retries a changed cover and falls back to its own original', async () => {
  getThumbnail.mockResolvedValueOnce('old').mockRejectedValueOnce(new Error('missing'))
  const { result, rerender } = renderHook(path => useThumbnail(3, path), { initialProps: 'old.jpg' })
  await waitFor(() => expect(result.current).toBe('asset:old'))
  rerender('new.jpg')
  await waitFor(() => expect(result.current).toBe('asset:new.jpg'))
})
