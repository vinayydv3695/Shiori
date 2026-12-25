import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const seriesKey = (sourceId: string, contentId: string) => JSON.stringify([sourceId, contentId])

export function chapterNumber(value: string | number | undefined) {
  if (value == null || String(value).trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function nextChapter<T extends { chapter: string }>(chapters: T[], current: T) {
  const number = chapterNumber(current.chapter)
  if (number == null) return
  let next: T | undefined
  let nearest = Infinity
  for (const chapter of chapters) {
    const n = chapterNumber(chapter.chapter)
    if (n != null && n > number && n < nearest) {
      nearest = n
      next = chapter
    }
  }
  return next
}

interface Series {
  sourceId: string
  contentId: string
  title: string
  watch?: boolean
  autoNext?: boolean
  latest?: number
  paths?: Record<string, string>
}
interface FollowState {
  series: Record<string, Series>
  update: (item: Series) => void
  remember: (item: Series, id: string, path: string) => void
}

export const useMangaFollowStore = create<FollowState>()(persist((set, get) => ({
  series: {},
  update: item => set(state => {
    const key = seriesKey(item.sourceId, item.contentId)
    return { series: { ...state.series, [key]: { ...state.series[key], ...item } } }
  }),
  remember: (item, id, path) => {
    const current = get().series[seriesKey(item.sourceId, item.contentId)]
    get().update({ ...item, paths: { ...current?.paths, [id]: path } })
  },
}), { name: 'shiori-manga-follow-v1' }))
