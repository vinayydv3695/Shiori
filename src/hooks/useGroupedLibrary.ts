const seriesExtractCache = new Map<string, string | null>();
const MAX_EXTRACT_CACHE = 5000;

export function tryExtractSeries(title: string): string | null {
  if (!title) return null;
  const cached = seriesExtractCache.get(title);
  if (cached !== undefined) return cached;

  // A bare number inside a title or a publication year is not a volume.
  const clean = title.replace(/^\[[^\]]+\]\s*/, '').trim()
  const explicit = clean.match(/^(.+?)(?:[\s:–—_-]+|(?=#))(?:vol(?:ume)?\.?|v|bk\.?|book|ch(?:apter)?\.?|ep(?:isode)?\.?|#)\s*\d+(?:\.\d+)?\b/i)
  const numbered = clean.match(/^(.+?)[\s_-]+\d{1,3}(?:\.\d+)?(?:\s*[-–—:]\s+.+|\s*\((?:digital|scan|web)\))?$/i)
  const result = (explicit || numbered)?.[1].trim() || null

  if (seriesExtractCache.size >= MAX_EXTRACT_CACHE) {
    seriesExtractCache.clear();
  }
  seriesExtractCache.set(title, result);
  return result;
}

export function extractSeriesTitle(book: Book): string | null {
  return book.series?.trim() || tryExtractSeries(book.title);
}

/**
 * useGroupedLibrary — Shiori v3.0
 *
 * Implements series grouping logic for manga_comics domain.
 * Groups books by `series` field, sorts volumes by `series_index`,
 * and returns mixed array of book and series group items.
 */

import { useMemo } from 'react'
import type { Book } from '@/lib/tauri'
import { compareBooksNatural } from '@/lib/seriesSorting'



export interface SeriesGroup {
  id: string
  title: string
  books: Book[]
  bookCount: number
  firstCover?: string
  authors: Set<string>
  rating?: number
  tags: Set<string>
  publishedDate?: string
  publisher?: string
}

export type GroupedItem =
  | { type: 'book'; data: Book }
  | { type: 'series'; data: SeriesGroup }

/**
 * Groups books by series when in manga_comics domain.
 * Books with series are grouped, standalone books remain as individual items.
 *
 * @param books - Array of books to group
 * @param enableGrouping - Whether to enable grouping (typically manga_comics domain)
 * @returns Mixed array of standalone books and series groups
 */
export function groupBooksBySeries(
  books: Book[],
  enableGrouping: boolean = false
): GroupedItem[] {
  if (!enableGrouping || books.length === 0) {
    return books.map((book) => ({ type: 'book' as const, data: book }))
  }

  const seriesMap = new Map<string, Book[]>()
  const order: (Book | string)[] = []

  for (let i = 0; i < books.length; i++) {
    const book = books[i]
    const series = extractSeriesTitle(book)
    if (series) {
      const key = series.toLowerCase().replace(/\s+/g, " ")
      let list = seriesMap.get(key)
      if (!list) {
        list = []
        seriesMap.set(key, list)
        order.push(key)
      }
      list.push(book)
    } else {
      order.push(book)
    }
  }

  const groupedItems: GroupedItem[] = []

  // Keep the user's library sort order. Sort only the volumes inside each group.
  for (const entry of order) {
    if (typeof entry !== 'string') {
      groupedItems.push({ type: 'book', data: entry })
      continue
    }
    const seriesBooks = seriesMap.get(entry)!
    if (seriesBooks.length === 1) {
      groupedItems.push({ type: 'book', data: seriesBooks[0] })
      continue
    }
    const seriesTitle = extractSeriesTitle(seriesBooks[0])!
    seriesBooks.sort((a, b) => compareBooksNatural(a, b, 'chapter_asc'))

    const authorsSet = new Set<string>()
    const tagsSet = new Set<string>()
    let maxRating = 0

    for (let j = 0; j < seriesBooks.length; j++) {
      const b = seriesBooks[j]
      if (b.authors) {
        for (let k = 0; k < b.authors.length; k++) {
          authorsSet.add(b.authors[k].name)
        }
      }
      if (b.tags) {
        for (let k = 0; k < b.tags.length; k++) {
          tagsSet.add(b.tags[k].name)
        }
      }
      if (b.rating && b.rating > maxRating) {
        maxRating = b.rating
      }
    }

    const firstBook = seriesBooks[0]

    groupedItems.push({
      type: 'series',
      data: {
        id: seriesTitle.toLowerCase().replace(/\s+/g, '-'),
        title: seriesTitle,
        books: seriesBooks,
        bookCount: seriesBooks.length,
        firstCover: firstBook?.cover_path,
        authors: authorsSet,
        rating: maxRating || undefined,
        tags: tagsSet,
        publishedDate: firstBook?.pubdate,
        publisher: firstBook?.publisher,
      }
    })
  }

  return groupedItems
}

export function useGroupedLibrary(
  books: Book[],
  enableGrouping: boolean = false
): GroupedItem[] {
  return useMemo(() => groupBooksBySeries(books, enableGrouping), [books, enableGrouping])
}
