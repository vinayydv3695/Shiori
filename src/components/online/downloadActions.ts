import { api } from '@/lib/tauri';
import { useToastStore } from '@/store/toastStore';
import type { DownloadProgress } from '@/store/onlineDownloadStore';

export async function openImportedBook(path: string): Promise<boolean> {
  try {
    const [book] = await api.getBooksByPaths([path]);
    if (book?.id && !book.in_trash) {
      window.dispatchEvent(new CustomEvent('open-book', { detail: { bookId: book.id } }));
      return true;
    }
  } catch {
    // The library can change after a completed transfer.
  }
  useToastStore.getState().addToast({
    title: 'Book unavailable', description: 'Check your library for a moved or previously imported copy.',
    variant: 'error', duration: 5000,
  });
  return false;
}

export function cardStatus(item?: DownloadProgress) {
  if (!item) return;
  switch (item.status) {
    case 'completed': return item.libraryPath ? 'Open' : 'In library';
    case 'cancelled':
    case 'error': return 'Retry';
    case 'queued': return 'Queued';
    case 'paused': return 'Paused';
    case 'importing': return 'Adding…';
    case 'assembling': return 'Building EPUB…';
    case 'resolving': return 'Finding file…';
    case 'downloading':
      return item.total_bytes
        ? item.unit === 'chapters' ? `${item.downloaded_bytes} / ${item.total_bytes} chapters`
          : `${Math.min(100, Math.round(100 * item.downloaded_bytes / item.total_bytes))}%`
        : 'Downloading…';
  }
}
