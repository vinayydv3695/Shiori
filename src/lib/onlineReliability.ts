import { getErrorMessage } from '@/lib/errors'

export function sourceMessage(error: unknown): string {
  const text = getErrorMessage(error)
  if (error && typeof error === 'object' && 'userMessage' in error &&
      error.userMessage === text && !/https?:\/\/|error sending request|dns error/i.test(text)) return text
  if (/cancel/i.test(text)) return 'Download cancelled.'
  if (/429|rate.?limit|too many requests/i.test(text)) return 'This source is busy. Wait a few minutes and retry.'
  if (/403|captcha|cloudflare|challenge|verification|forbidden/i.test(text)) return 'This source requires verification. Open the source settings and verify access.'
  if (/404|410|not found/i.test(text)) return 'This item is no longer available at this address. Refresh the listing or try another source.'
  if (/timeout|timed out|stalled/i.test(text)) return 'The source took too long to respond. Retry or choose another source.'
  if (/https?:\/\/|network|dns|connect|request failed|failed to fetch|error sending|tls|\b5\d\d\b/i.test(text)) {
    return 'Could not reach this source. Check your connection or try another source.'
  }
  return text || 'The source could not complete this request. Please retry.'
}

// Only repeat idempotent transfers. Never retry an import, cancellation or verification.
export async function retryTransfer<T>(transfer: () => Promise<T>): Promise<T> {
  try {
    return await transfer()
  } catch (error) {
    const text = getErrorMessage(error)
    if (/cancel|challenge|verification|forbidden|captcha|\b4\d\d\b|rate.?limit/i.test(text) ||
      !/timed out|timeout|stalled|connection reset|connection closed|network|unexpected eof|\b50[234]\b/i.test(text)) throw error
    await new Promise(resolve => setTimeout(resolve, 1200))
    return transfer()
  }
}
