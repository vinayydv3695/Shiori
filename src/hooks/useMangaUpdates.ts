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
    void checkMangaUpdates()
    const timer = window.setInterval(checkMangaUpdates, 60_000)
    window.addEventListener('online', checkMangaUpdates)
    document.addEventListener('visibilitychange', checkMangaUpdates)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', checkMangaUpdates)
      document.removeEventListener('visibilitychange', checkMangaUpdates)
    }
  }, [])
}
