import { Readability } from '@mozilla/readability'
import { sanitizeArticleHTML } from './sanitize'
import { stripHtmlTags } from './rssUtils'

// Work in an inert document. The publisher's scripts, navigation and styles
// must never become part of the WebView that hosts Shiori.
export function readerHtml(html: string, url: string | null): string {
  const template = document.createElement('template')
  template.innerHTML = sanitizeArticleHTML(html)
  for (const el of template.content.querySelectorAll('a[href], img[src]')) {
    const attr = el.tagName === 'IMG' ? 'src' : 'href'
    const value = el.getAttribute(attr)!
    el.removeAttribute(attr)
    try {
      const absolute = new URL(value, url || undefined)
      if (/^https?:$/.test(absolute.protocol)) el.setAttribute(attr, absolute.href)
    } catch { /* Leave malformed links as plain text. */ }
  }
  return template.innerHTML
}

export function extractRssArticle(html: string, url: string, feedHtml: string): string | null {
  const doc = document.implementation.createHTMLDocument('')
  doc.documentElement.innerHTML = html
  doc.querySelectorAll('base, script, style, iframe, form, nav, aside, [hidden]').forEach(el => el.remove())
  const base = doc.createElement('base')
  base.href = url
  doc.head.prepend(base)
  const parsed = new Readability(doc, { charThreshold: 120, maxElemsToParse: 30000 }).parse()
  if (!parsed?.content) return null
  const body = readerHtml(parsed.content, url)
  const text = stripHtmlTags(body)
  // A short notice, empty JS shell or truncated page must not replace a better feed copy.
  if (text.length < 120 || text.length <= stripHtmlTags(feedHtml).length) return null
  return body
}
