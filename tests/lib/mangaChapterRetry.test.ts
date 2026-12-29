import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelChapterRetry, downloadChapterWithRetry } from '@/lib/mangaChapterRetry';

const interrupted = 'Failed to read image bytes: error decoding response body';

describe('chapter download retries', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('recovers from a truncated image and a structured server error', async () => {
    const transfer = vi.fn().mockRejectedValueOnce(interrupted)
      .mockRejectedValueOnce(JSON.stringify({
        message: 'Image fetch failed with status 503 Service Unavailable',
        userMessage: 'Try again', kind: 'unknown', technicalDetails: '', suggestions: [],
      })).mockResolvedValue('chapter.cbz');
    const notify = vi.fn();
    const result = downloadChapterWithRetry('a', transfer, notify);
    await vi.advanceTimersByTimeAsync(1999);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('Retry 1/3 in 2s…');
    await vi.advanceTimersByTimeAsync(5000);
    expect(transfer).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('chapter.cbz');
    expect(transfer).toHaveBeenCalledTimes(3);
  });

  it('stops after three retries and preserves the last error', async () => {
    const transfer = vi.fn().mockRejectedValue(interrupted);
    const result = expect(downloadChapterWithRetry('a', transfer, vi.fn())).rejects.toBe(interrupted);
    await vi.advanceTimersByTimeAsync(16999);
    expect(transfer).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(transfer).toHaveBeenCalledTimes(4);
  });

  it.each(['download cancelled', 'Failed to fetch image: HTTP 403', 'Image fetch failed with status 404',
    'HTTP 429', 'Cloudflare verification required', 'unsafe URL', 'No space left on device'])(
    'skips retries for %s', async error => {
      const transfer = vi.fn().mockRejectedValue(error);
      await expect(downloadChapterWithRetry('a', transfer, vi.fn())).rejects.toBe(error);
      expect(transfer).toHaveBeenCalledTimes(1);
    });

  it('cancels a pending retry without stopping the other chapter', async () => {
    const first = vi.fn().mockRejectedValue(interrupted);
    const second = vi.fn().mockRejectedValueOnce(interrupted).mockResolvedValue('b.cbz');
    const a = downloadChapterWithRetry('a', first, vi.fn());
    const b = downloadChapterWithRetry('b', second, vi.fn());
    await vi.advanceTimersByTimeAsync(50);
    cancelChapterRetry('a');
    await expect(a).rejects.toThrow(/cancelled/);
    await vi.runAllTimersAsync();
    await expect(b).resolves.toBe('b.cbz');
    expect(first).toHaveBeenCalledTimes(1);
  });
});
