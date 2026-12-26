import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useScrollFrame } from '@/hooks/useScrollFrame'

it('samples the last scroll using current state and cancels on unmount', () => {
  vi.useFakeTimers()
  try {
    const first = vi.fn()
    const latest = vi.fn()
    const hook = renderHook(fn => useScrollFrame(fn), { initialProps: first })
    hook.result.current()
    vi.advanceTimersByTime(30)
    expect(first).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 30; i++) hook.result.current()
    hook.rerender(latest)
    vi.advanceTimersByTime(150)
    expect(latest).toHaveBeenCalledTimes(1)
    hook.result.current()
    hook.unmount()
    vi.advanceTimersByTime(300)
    expect(latest).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
