import { beforeEach, describe, expect, it, vi } from 'vitest';

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (event: { payload: any }) => void>() }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, handler: (event: { payload: any }) => void) => {
    handlers.set(name, handler);
    return Promise.resolve(() => {});
  }),
}));

import { useOnlineDownloadStore } from '@/store/onlineDownloadStore';

describe('managed book download lifecycle', () => {
  beforeEach(() => {
    useOnlineDownloadStore.setState({ downloads: {} });
    useOnlineDownloadStore.getState().initializeListeners();
  });

  it('treats validated-file completion as importing until the caller confirms ingest', () => {
    useOnlineDownloadStore.getState().registerDownload('md5-id', 'Book', 'bytes', true);
    useOnlineDownloadStore.getState().setDownload('md5-id', {
      target_id: 'md5-id', status: 'resolving', downloaded_bytes: 0, total_bytes: null,
      title: 'Book', managedImport: true,
    });

    handlers.get('online-book-download-progress')!({ payload: {
      target_id: 'md5-id', status: 'completed', downloaded_bytes: 100, total_bytes: 100,
    } });

    expect(useOnlineDownloadStore.getState().downloads['md5-id'].status).toBe('importing');
    useOnlineDownloadStore.getState().setDownload('md5-id', {
      target_id: 'md5-id', status: 'completed', downloaded_bytes: 100, total_bytes: 100, title: 'Book',
    });
    expect(useOnlineDownloadStore.getState().downloads['md5-id'].status).toBe('completed');
  });

  it('retains partial pages on cancellation and ignores late events after an error', () => {
    const store = useOnlineDownloadStore.getState();
    const current = () => useOnlineDownloadStore.getState().downloads.ch;
    store.registerDownload('ch', 'Chapter', 'pages', true);
    const progress = handlers.get('online-manga-download-progress')!;
    progress({ payload: { chapter_id: 'ch', pages_downloaded: 5, total_pages: 9 } });
    store.finishChapterFailure('ch', 'cancelled', true);
    expect(current()).toMatchObject({ status: 'cancelled', downloaded_bytes: 5, total_bytes: 9 });
    store.registerDownload('ch', 'Chapter', 'pages', true);
    store.finishChapterFailure('ch', 'offline', false);
    progress({ payload: { chapter_id: 'ch', pages_downloaded: 8, total_pages: 9 } });
    expect(current()).toMatchObject({ status: 'error', error: 'offline' });
  });

  it('keeps a chapter importing until confirmed and ignores late page events', () => {
    const store = useOnlineDownloadStore.getState();
    const current = () => useOnlineDownloadStore.getState().downloads.ch;
    store.registerDownload('ch', 'First chapter', 'pages', true);
    const progress = handlers.get('online-manga-download-progress')!;
    const payload = { chapter_id: 'ch', pages_downloaded: 2, total_pages: 2 };
    progress({ payload });
    expect(current().status).toBe('importing');
    store.setDownload('ch', { ...current(), status: 'completed', libraryPath: 'one.cbz' });
    progress({ payload });
    expect(current()).toMatchObject({ status: 'completed', libraryPath: 'one.cbz' });
    store.setDownload('ch', { ...current(), status: 'error', error: 'failed' });
    store.registerDownload('ch', 'First chapter', 'pages', true);
    expect(current().status).toBe('downloading');
    expect(current().libraryPath).toBeUndefined();
    expect(current().error).toBeUndefined();
    progress({ payload });
    expect(current().status).toBe('importing');
  });
});
