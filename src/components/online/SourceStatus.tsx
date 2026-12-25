import { useEffect } from 'react'
import { useSourceHealthStore } from '@/store/sourceHealthStore'
import { checkCatalog } from '@/lib/checkCatalog'

const interval = 10 * 60_000

export function SourceStatus({ id }: { id: string }) {
  const stats = useSourceHealthStore(s => s.bySource[id])
  useEffect(() => {
    let active = true
    async function check() {
      if (document.hidden || navigator.onLine === false) return
      const state = useSourceHealthStore.getState()
      const last = state.bySource[id]
      if (Date.now() - Math.max(last?.lastSuccessAt ?? 0, last?.lastFailureAt ?? 0) < interval) return
      const result = await checkCatalog(id)
      if (active && last === useSourceHealthStore.getState().bySource[id]) state.recordHealth(id, result)
    }
    void check()
    const timer = setInterval(check, interval)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [id])
  if (!stats) return null
  const level = stats.consecutiveFailures > 1 ? 'Unavailable' : stats.consecutiveFailures ? 'Degraded' : 'Working'
  return <span title={level} aria-label={level} role="img" className={`inline-block shrink-0 ml-1.5 w-2 h-2 rounded-full ring-1 ring-background/60 ${level === 'Working' ? 'bg-emerald-500' : level === 'Degraded' ? 'bg-amber-500' : 'bg-red-500'}`} />
}
