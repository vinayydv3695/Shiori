import { registerMemoryCache } from '@/lib/lowMemory';
import { useState, useEffect } from 'react'
import { api } from '@/lib/tauri'
import { convertFileSrc } from '@tauri-apps/api/core'
import { lruGet, lruSet } from '@/lib/lruCache'

// Module-level thumbnail cache (like coverCache): thumbnails survive
// component unmount/remount, so scrolling back to a book skips the
// getThumbnail IPC round-trip. Size-guarded; only successful thumbs cached.
const THUMB_CACHE_MAX = 2_000
const thumbCache = new Map<string, string>()
registerMemoryCache('thumbnails', () => thumbCache.clear())
const pending = new Map<string, Promise<string | null>>()

async function loadThumbnail(bookId: number, key: string) {
  const cached = lruGet(thumbCache, key)
  if (cached) return cached
  const active = pending.get(key)
  if (active) return active

  const request = api.getThumbnail(bookId).then(path => {
    if (!path) return null
    const url = convertFileSrc(path)
    lruSet(thumbCache, key, url, THUMB_CACHE_MAX)
    return url
  })
  pending.set(key, request)
  try {
    return await request
  } finally {
    pending.delete(key)
  }
}

export function useThumbnail(bookId: number | undefined, originalCoverPath?: string | null) {
  const key = bookId ? `${bookId}:${originalCoverPath ?? ''}` : null
  const [result, setResult] = useState<{ key: string; url: string | null } | null>(null)

  useEffect(() => {
    if (!bookId || !key) return
    let active = true
    loadThumbnail(bookId, key).catch(() => null).then(thumb => {
      if (active) setResult({ key, url: thumb ?? (originalCoverPath ? convertFileSrc(originalCoverPath) : null) })
    })
    return () => { active = false }
  }, [bookId, key, originalCoverPath])

  return key && result?.key === key ? result.url : null
}
