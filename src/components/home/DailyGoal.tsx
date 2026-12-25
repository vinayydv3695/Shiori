import { useEffect, useState } from 'react'
import { api } from '@/lib/tauri'
import { usePreferencesStore } from '@/store/preferencesStore'
import { useUIStore } from '@/store/uiStore'

export function DailyGoal() {
  const target = usePreferencesStore(s => s.preferences?.dailyReadingGoalMinutes ?? 30)
  const [seconds, setSeconds] = useState<number>()
  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const rows = await api.getDailyReadingStats(1)
        const now = new Date()
        const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,10)
        if (active) setSeconds(rows.find(r => r.date === today)?.total_seconds ?? 0)
      } catch {
        if (active) setSeconds(undefined)
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh) }
  }, [])
  if (seconds == null || target <= 0) return null
  const minutes = Math.floor(seconds / 60)
  return (
    <button type="button" className="block text-left w-full py-2 min-h-12" onClick={() => useUIStore.getState().setCurrentView('statistics')}>
      <span className="flex justify-between text-sm gap-3">
        <span className="font-medium">{minutes >= target ? 'Daily goal reached' : 'Reading today'}</span>
        <span className="tabular-nums text-muted-foreground">{minutes} / {target} min</span>
      </span>
      <progress aria-label="Daily reading goal" className="block w-full h-1.5 mt-2 accent-primary" value={Math.min(target * 60, seconds)} max={target * 60} />
    </button>
  )
}
