import { describe, expect, it } from 'vitest'
import { extractRssArticle, readerHtml } from '@/lib/rssArticle'

const url = 'https://example.org/news/story'
const paragraph = 'This is the first paragraph of our story, with enough words for a meaningful test of extraction. '.repeat(4)

describe('RSS full article', () => {
  it('keeps later paragraphs and resolves relative links against the final page URL', () => {
    const html = `<html><head><title>A story from the library</title></head><body>
      <nav>Skip this menu</nav><article><h1>A story from the library</h1>
      <p>${paragraph}</p><p>Second section with <a href="more">further reading</a>.</p>
      <img src="/photo.jpg" onerror="bad()"><script>bad()</script>
      <p>${paragraph}The last line.</p></article></body></html>`
    const body = extractRssArticle(html, url, 'A short preview')
    expect(body).toContain('The last line.')
    expect(body).toContain('https://example.org/news/more')
    expect(body).toContain('https://example.org/photo.jpg')
    expect(body).not.toMatch(/bad\(|Skip this menu/)
  })
  it('prefers a complete feed to a short or empty page', () => {
    expect(extractRssArticle('<body></body>', url, 'Preview')).toBeNull()
    expect(extractRssArticle('<article><p>' + paragraph + '</p></article>', url, paragraph.repeat(2))).toBeNull()
  })
  it('filters executable links and inline events in feed fallbacks too', () => {
    expect(readerHtml('<a href="javascript:alert(1)">link</a><img src="file:///tmp/x" onerror="bad()">', url))
      .not.toMatch(/javascript:|file:|onerror/)
  })
})
