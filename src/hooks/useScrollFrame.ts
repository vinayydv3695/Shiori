import { useCallback, useLayoutEffect, useRef } from 'react'

// Coalesce scroll bursts without dropping the final position. Read from the
// current canvas on the next eligible frame, never from a saved scroll event.
export function useScrollFrame(readPosition: () => void, interval = 150) {
  const read = useRef(readPosition)
  const frame = useRef<number | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const next = useRef(0)
  useLayoutEffect(() => { read.current = readPosition }, [readPosition])
  useLayoutEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    if (timer.current !== undefined) window.clearTimeout(timer.current)
    frame.current = timer.current = undefined
  }, [])

  return useCallback(() => {
    if (frame.current !== undefined || timer.current !== undefined) return
    const schedule = () => {
      timer.current = undefined
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        next.current = performance.now() + interval
        read.current()
      })
    }
    const delay = next.current - performance.now()
    if (delay > 0) timer.current = window.setTimeout(schedule, delay)
    else schedule()
  }, [interval])
}
