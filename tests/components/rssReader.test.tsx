import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { RSSArticleReader } from '@/components/rss/RSSArticleReader'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@/lib/externalLinks', () => ({ handleExternalLinkClick: vi.fn(), openExternal: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const article = {
  id: 7, feed_id: 1, title: 'Story', author: null, url: 'https://example.org/story',
  content: '<p>Preview</p>', summary: '<p>Preview</p>', published: null,
  guid: 'one', is_read: false, epub_book_id: null, created_at: '',
}
const full = '<article><p>' + 'More detail from this story. '.repeat(260) + '</p><p>Final line.</p></article>'

it('shows one fallback, retries a failed request and updates reading time', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([article.url, full])
  render(<RSSArticleReader article={article} onClose={vi.fn()} />)
  expect(screen.getAllByText('Preview')).toHaveLength(1)
  fireEvent.click(await screen.findByText('Retry'))
  expect(await screen.findByText('Final line.')).toBeVisible()
  expect(screen.queryByText('Preview')).toBeNull()
  expect(screen.getByText('7 min read')).toBeVisible()
  expect(invoke).toHaveBeenCalledWith('get_rss_article_page', {articleId: 7})
})

it('keeps a feed-only article readable without a publisher request', () => {
  render(<RSSArticleReader article={{...article, content:'', url:null}} onClose={vi.fn()} />)
  expect(screen.getByText('Preview')).toBeVisible()
  expect(invoke).not.toHaveBeenCalled()
})
