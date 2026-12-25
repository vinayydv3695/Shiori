import { useContext, useEffect, useState } from 'react'
import { api } from '@/lib/tauri'
import { useShelfStore } from '@/store/shelfStore'
import { useUIStore } from '@/store/uiStore'
import { OpenSearchResult } from './openSearchResult'

type Hit = { key: string, title: string, detail: string, open: () => void }
type Results = { query: string, hits: Hit[], incomplete: boolean }

export function LibraryMatches({ value, dismiss, inline = false }: {
  value: string, dismiss: () => void, inline?: boolean
}) {
  const query = value.trim()
  const openBook = useContext(OpenSearchResult)
  const [results, setResults] = useState<Results>()
  useEffect(() => {
    if (!query) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const [books, shelves, notes] = await Promise.allSettled([
        api.searchBooks({ query, limit: 6, offset: 0, in_trash: false }),
        api.searchShelfNames(query),
        api.searchAnnotationsGlobal(query, undefined, undefined, undefined, 4),
      ])
      if (cancelled) return
      const hits: Hit[] = []
      if (books.status === 'fulfilled') {
        for (const book of books.value.books.slice(0, 6)) {
          const id = book.id
          if (!id) continue
          hits.push({ key: 'b' + id, title: book.title,
            detail: book.authors?.map(a => a.name).join(', ') || book.file_format,
            open: () => openBook(id) })
        }
      }
      if (shelves.status === 'fulfilled') {
        for (const shelf of shelves.value) {
          hits.push({ key: 's' + shelf.id, title: shelf.name, detail: shelf.isSmart ? 'Smart shelf' : 'Shelf',
            open: () => {
              useUIStore.getState().setCurrentView('shelves')
              useShelfStore.getState().selectShelf(shelf)
            } })
        }
      }
      if (notes.status === 'fulfilled') {
        for (const { annotation: a, book_title } of notes.value) {
          hits.push({ key: 'a' + a.id, title: a.noteContent || a.selectedText || a.chapterTitle || book_title,
            detail: [a.annotationType, book_title].join(' · '),
            open: () => openBook(a.bookId, a.cfiRange || a.location, a.id) })
        }
      }
      setResults({ query, hits, incomplete: [books,shelves,notes].some(r => r.status === 'rejected') })
    }, 160)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [query, openBook])

  if (!query) return null
  return (
    <div role="region" aria-label="Library results"
      className={`${inline ? 'mt-2' : 'absolute top-full inset-x-0 mt-2 shadow-lg z-50'} bg-popover text-popover-foreground border rounded-xl max-h-[min(46dvh,26rem)] overflow-y-auto overscroll-contain p-1`}>
      {results?.query !== query ? <p role="status" className="p-3 text-sm">Searching library…</p> : <>
        {results.hits.map(hit => (
          <button key={hit.key} type="button" className="block w-full text-left px-3 py-2 min-h-12 hover:bg-muted focus-visible:bg-muted rounded-lg"
            onMouseDown={e => e.preventDefault()} onClick={() => { dismiss(); hit.open() }}>
            <span className="block truncate text-sm font-medium">{hit.title}</span>
            <span className="block truncate text-xs text-muted-foreground">{hit.detail}</span>
          </button>
        ))}
        {results.incomplete ? <p role="status" className="p-3 text-sm">Some library results are unavailable.</p>
          : !results.hits.length && <p role="status" className="p-3 text-sm">No matching books, shelves or notes.</p>}
      </>}
    </div>
  )
}
