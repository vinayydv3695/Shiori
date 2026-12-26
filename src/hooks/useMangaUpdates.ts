import { useEffect } from 'react'
import { pluginApi } from '@/lib/pluginSources'
import { chapterNumber, useMangaFollowStore } from '@/store/mangaFollowStore'
import { useSourceStore } from '@/store/sourceStore'
import { useToastStore } from '@/store/toastStore'

const interval = 30 * 60_000
const checked = new Map<string, number>()

export async function checkMangaUpdates() {
  for (const [key, series] of Object.entries(useMangaFollowStore.getState().series)) {
    if (document.hidden || navigator.onLine === false) return
    const enabled = () => useSourceStore.getState().sources.some(s =>
      s.id === series.sourceId && s.enabled && s.implemented)
    if (!series.watch || !enabled() || Date.now() - (checked.get(key) ?? -Infinity) < interval) continue
    checked.set(key, Date.now())
    try {
      const chapters = await pluginApi.getChapters(series.sourceId, series.contentId)
      const store = useMangaFollowStore.getState()
      const current = store.series[key]
      if (!current?.watch || !enabled()) continue
      const latest = chapters.reduce((max, ch) => Math.max(max, chapterNumber(ch.number) ?? -Infinity), -Infinity)
      if (!Number.isFinite(latest) || latest <= (current.latest ?? -Infinity)) continue
      store.update({ ...current, latest })
      if (current.latest != null) useToastStore.getState().addToast({
        title: 'New chapter available', description: current.title + ' · Chapter ' + latest,
        variant: 'info', duration: 8000,
      })
    } catch {
      // Keep the prior chapter number. Retry during the next scheduled check.
    }
  }
}

export function useMangaUpdates() {
  useEffect(() => {
    let timer: number | undefined
    let running = false
    let stopped = false

    function schedule() {
      window.clearTimeout(timer)
      if (running || stopped || document.hidden || navigator.onLine === false) return
      const series = useMangaFollowStore.getState().series
      const sources = useSourceStore.getState().sources
      let due = Infinity
      for (const [key, item] of Object.entries(series)) {
        if (!item.watch || !sources.some(s => s.id === item.sourceId && s.enabled && s.implemented)) continue
        const last = checked.get(key)
        due = Math.min(due, last == null ? 0 : last + interval)
      }
      if (!Number.isFinite(due)) return
      // Allow first paint and collapse bursts of follow/visibility changes.
      timer = window.setTimeout(async () => {
        running = true
        try { await checkMangaUpdates() }
        finally { running = false; schedule() }
      }, Math.max(1500, due - Date.now()))
    }

    const unsubscribe = useMangaFollowStore.subscribe(schedule)
    const unsubscribeSources = useSourceStore.subscribe((state, prev) => {
      if (state.sources !== prev.sources) schedule()
    })
    schedule()
    window.addEventListener('online', schedule)
    window.addEventListener('offline', schedule)
    document.addEventListener('visibilitychange', schedule)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      unsubscribe()
      unsubscribeSources()
      window.removeEventListener('online', schedule)
      window.removeEventListener('offline', schedule)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [])
}
