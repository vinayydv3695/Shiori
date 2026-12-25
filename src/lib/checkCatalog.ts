import { pluginApi, type SourceHealth } from '@/lib/pluginSources'
import { invoke } from '@tauri-apps/api/core'

const checking = new Map<string, Promise<SourceHealth>>()

export function checkCatalog(id: string): Promise<SourceHealth> {
  const pending = checking.get(id)
  if (pending) return pending
  const probe = (async (): Promise<SourceHealth> => {
    try {
      if (id === 'gutenberg') {
        const page = await invoke<{results: unknown[]}>('search_gutenberg_catalog', {query: '', page: 1})
        return page?.results?.length ? 'available' : 'unknown'
      }
      return await pluginApi.sourceHealth(id) ?? 'unknown'
    } catch {
      return 'unavailable'
    }
  })().finally(() => checking.delete(id))
  checking.set(id, probe)
  return probe
}
