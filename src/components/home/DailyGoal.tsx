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
  const percent = Math.min(100, Math.max(0, seconds / (target * 60) * 100))
  return (
    <button type="button" className="flex items-center gap-3 text-left w-full rounded-full py-1 pr-4 hover:bg-primary/5"
      onClick={() => useUIStore.getState().setCurrentView('statistics')}>
      <span role="progressbar" aria-label="Daily reading goal" aria-valuenow={Math.floor(percent)}
        aria-valuetext={minutes + ' of ' + target + ' minutes'}
        className="relative grid size-14 shrink-0 place-items-center text-primary">
        <svg className="absolute inset-0 size-full -rotate-90" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="21" stroke="currentColor" opacity=".14" strokeWidth="4" />
          {percent > 0 && <circle cx="24" cy="24" r="21" stroke="currentColor" strokeWidth="4"
            pathLength="100" strokeDasharray={percent + ' 100'} strokeLinecap="round" />}
        </svg>
        <span className="text-xs font-bold tabular-nums">{Math.floor(percent)}%</span>
      </span>
      <span className="grid gap-0.5 text-sm">
        <span className="font-semibold">{minutes >= target ? 'Daily goal reached' : 'Reading today'}</span>
        <span className="tabular-nums text-muted-foreground">{minutes} / {target} min</span>
      </span>
    </button>
  )
}
