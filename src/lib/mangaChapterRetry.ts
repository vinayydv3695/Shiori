import { parseError } from './errors';

const retryDelays = [2000, 5000, 10000];
const active = new Map<string, AbortController>();

export function cancelChapterRetry(chapterId: string) {
  active.get(chapterId)?.abort();
}

function isTransient(error: unknown): boolean {
  const { message, userMessage } = parseError(error);
  const text = message + ' ' + userMessage;
  if (/cancel|captcha|cloudflare|verification|verify|challenge|forbidden|unsafe|permission|disabled|unauthorized|not found|rate.?limit|too many requests|disk full|no space left/i.test(text)) return false;
  const status = text.match(/(?:^|\bhttp(?:\/\d(?:\.\d)?)?\s*|\bstatus[: ]+)([45]\d\d)\b/i)?.[1];
  if (status) return status === '408' || status.startsWith('5');
  return /failed to read image bytes|error decoding response body|failed to fetch image|network|connection|timed? ?out|stalled|unexpected eof|dns|error sending request|failed to send/i.test(text);
}

function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

// Keep the same worker slot and chapter ID so the backend can reuse saved pages.
// Only retry the transfer. Library import must run once after a successful CBZ.
export async function downloadChapterWithRetry<T>(
  chapterId: string,
  transfer: () => Promise<T>,
  onRetry: (reason?: string) => void,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  active.set(chapterId, controller);
  try {
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) throw new Error('Download cancelled');
      try {
        return await transfer();
      } catch (error) {
        if (signal.aborted) throw new Error('Download cancelled');
        const delay = retryDelays[attempt];
        if (!delay || !isTransient(error)) throw error;
        onRetry(`Retry ${attempt + 1}/${retryDelays.length} in ${delay / 1000}s…`);
        await waitForRetry(delay, signal);
        onRetry();
      }
    }
  } finally {
    if (active.get(chapterId) === controller) active.delete(chapterId);
  }
}
