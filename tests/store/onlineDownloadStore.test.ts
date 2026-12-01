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
});
