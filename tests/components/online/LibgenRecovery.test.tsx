import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ModernBookCard } from '@/components/online/ModernBookCard';

vi.mock('@/lib/tauri', () => ({ api: {}, getProxyUrl: vi.fn() }));
vi.mock('@/store/onlineDownloadStore', () => ({
  useOnlineDownloadStore: (select: (state: unknown) => unknown) =>
    select({ downloads: { md5: { status: 'error', error: 'LibGen is unavailable' } } }),
}));

it('offers a separate Gutenberg search after LibGen fails without retrying or opening details', () => {
  const search = vi.fn();
  const retry = vi.fn();
  const details = vi.fn();
  render(<ModernBookCard id="record" downloadId="md5" title="The Time Machine"
    sourceId="libgen" action="Download" onAction={retry} onClick={details} onFindGutenberg={search} />);
  fireEvent.click(screen.getByRole('button', { name: 'Search Gutenberg' }));
  expect(search).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
  expect(details).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
  expect(retry).toHaveBeenCalledOnce();
});
