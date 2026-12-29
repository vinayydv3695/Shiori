import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SyncHealthPanel } from '@/components/companion/SyncHealthPanel';
import { usePeerAutoSync } from '@/hooks/usePeerAutoSync';
import { SyncClient } from '@/lib/sync';
import { usePeerSyncStore } from '@/store/peerSyncStore';
import { useReaderStore } from '@/store/readerStore';

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: { getState: () => ({ refreshLibrary: vi.fn() }) },
}));
vi.mock('@/lib/sync', () => ({
  SyncClient: {
    ensureBackup: vi.fn(async () => ['2026-12-19']),
    listHistory: vi.fn(async () => [{
      id: 3, title: 'Re Zero', previous: '20%', current: '35%', kind: 'progress', saved_at: '2026-12-19T12:00:00Z',
    }]),
    restore: vi.fn(), recoverBackup: vi.fn(async () => 1),
  },
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('compares versions before restore and recovers missing entries from a selected day', async () => {
  render(<SyncHealthPanel />);
  fireEvent.click(screen.getByText('Review and restore changes'));
  await screen.findByText('Earlier · 20%');
  screen.getByText('Current · 35%');
  fireEvent.click(screen.getByText('Restore…'));
  expect(SyncClient.restore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Restore earlier version'));
  await waitFor(() => expect(SyncClient.restore).toHaveBeenCalledWith(3));
  fireEvent.change(screen.getByLabelText('Backup date'), { target: { value: '2026-12-19' } });
  fireEvent.click(screen.getByText('Recover missing entries'));
  await waitFor(() => expect(SyncClient.recoverBackup).toHaveBeenCalledWith('2026-12-19'));
});

it('backs up offline, waits for reader close, and removes timers when unmounted', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: false });
  const sync = vi.fn(async () => undefined);
  usePeerSyncStore.setState({ initStore: async () => undefined, autoResumeSync: sync });
  useReaderStore.setState({ currentBookId: null });
  const { unmount } = renderHook(usePeerAutoSync);
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(SyncClient.ensureBackup).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
  vi.stubGlobal('navigator', { onLine: true });
  useReaderStore.setState({ currentBookId: 42 });
  window.dispatchEvent(new Event('online'));
  await act(() => vi.advanceTimersByTimeAsync(1800));
  expect(sync).not.toHaveBeenCalled();
  useReaderStore.setState({ currentBookId: null });
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(sync).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(120000));
  expect(sync).toHaveBeenCalledTimes(2);
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(120000));
  expect(sync).toHaveBeenCalledTimes(2);
  expect(SyncClient.ensureBackup).toHaveBeenCalledOnce();
});

it('coalesces wake events during a slow backup and syncs promptly after a reader closes mid-sync', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  let finishBackup!: () => void;
  let finishSync!: () => void;
  vi.mocked(SyncClient.ensureBackup).mockImplementationOnce(() =>
    new Promise(resolve => { finishBackup = () => resolve(['today']); }));
  const sync = vi.fn(async () => undefined as void).mockImplementationOnce(() =>
    new Promise<void>(resolve => { finishSync = resolve; }));
  usePeerSyncStore.setState({ initStore: async () => undefined, autoResumeSync: sync });
  useReaderStore.setState({ currentBookId: null });
  const { unmount } = renderHook(usePeerAutoSync);
  await act(() => vi.advanceTimersByTimeAsync(1600));
  window.dispatchEvent(new Event('online'));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(SyncClient.ensureBackup).toHaveBeenCalledOnce();
  expect(sync).not.toHaveBeenCalled();
  finishBackup();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(sync).toHaveBeenCalledOnce();
  useReaderStore.setState({ currentBookId: 42 });
  useReaderStore.setState({ currentBookId: null });
  finishSync();
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(sync).toHaveBeenCalledTimes(2);
  unmount();
});
