import { describe, it, expect, beforeEach, vi } from 'vitest';
import { usePeerSyncStore } from './peerSyncStore';
import { SyncClient } from '@/lib/sync';

vi.mock('@/lib/sync', () => ({
  SyncClient: {
    getServerStatus: vi.fn(),
    forgetHost: vi.fn(),
    scanForCompanions: vi.fn(),
    syncWithCompanion: vi.fn(),
  },
}));

describe('usePeerSyncStore', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    usePeerSyncStore.setState({
      discoveredDevices: [],
      isScanning: false,
      isSyncing: false,
      savedHost: null,
      failures: 0, retryAt: 0, lastError: null,
      lastSyncedAt: null,
      lastSyncSummary: null,
      autoSyncEnabled: true,
      isHostServerRunning: false,
    });
  });

  it('initializes from localStorage with saved host', async () => {
    localStorage.setItem('sync_host_ip', '192.168.1.10');
    localStorage.setItem('sync_host_port', '8081');
    localStorage.setItem('sync_host_token', 'token-abc');
    localStorage.setItem('sync_host_name', 'My PC');
    localStorage.setItem('sync_last_synced_at', '2026-11-03T10:00:00Z');
    localStorage.setItem('shiori_peer_auto_sync', 'true');

    vi.mocked(SyncClient.getServerStatus).mockResolvedValue(true);

    await usePeerSyncStore.getState().initStore();

    const state = usePeerSyncStore.getState();
    expect(state.savedHost).toEqual({
      ip: '192.168.1.10',
      port: 8081,
      token: 'token-abc',
      name: 'My PC',
    });
    expect(state.lastSyncedAt).toBe('2026-11-03T10:00:00Z');
    expect(state.autoSyncEnabled).toBe(true);
    expect(state.isHostServerRunning).toBe(true);
  });

  it('scans for companion devices', async () => {
    const mockDevices = [
      { name: 'Living Room PC', ip: '192.168.1.105', port: 8081, os: 'linux' },
    ];
    vi.mocked(SyncClient.scanForCompanions).mockResolvedValue(mockDevices);

    const devices = await usePeerSyncStore.getState().scanDevices();

    expect(devices).toEqual(mockDevices);
    expect(usePeerSyncStore.getState().discoveredDevices).toEqual(mockDevices);
    expect(usePeerSyncStore.getState().isScanning).toBe(false);
  });

  it('waits for an active discovery scan when a saved address fails', async () => {
    const savedHost = { ip: '192.168.1.5', port: 8081, token: 'saved', name: 'My PC' };
    const moved = { name: 'My_PC', ip: '192.168.1.9', port: 8081 };
    usePeerSyncStore.setState({ savedHost });
    let finish!: (devices: typeof moved[]) => void;
    vi.mocked(SyncClient.scanForCompanions).mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );
    vi.mocked(SyncClient.syncWithCompanion).mockRejectedValueOnce('Cannot reach desktop').mockResolvedValueOnce({
      host_device_name: 'My PC', received_books: 0, sent_books: 0, received_sessions: 0,
      sent_sessions: 0, timestamp: '2026-12-01T12:00:00Z', message: '',
    });
    const { scanDevices, autoResumeSync } = usePeerSyncStore.getState();
    const scan = scanDevices();
    const reconnect = autoResumeSync();
    await Promise.resolve();
    finish([moved]);
    await Promise.all([scan, reconnect]);
    expect(SyncClient.scanForCompanions).toHaveBeenCalledOnce();
    expect(SyncClient.syncWithCompanion).toHaveBeenLastCalledWith(moved.ip, moved.port, 'saved');
    expect(usePeerSyncStore.getState().savedHost?.ip).toBe(moved.ip);
  });

  it('performs sync and persists host info', async () => {
    const mockSummary = {
      sent_books: 2,
      sent_sessions: 4,
      received_books: 3,
      received_sessions: 6,
      message: 'Synced successfully',
      host_device_name: 'Desktop Server',
      timestamp: '2026-11-03T12:00:00Z',
    };
    vi.mocked(SyncClient.syncWithCompanion).mockResolvedValue(mockSummary);

    const result = await usePeerSyncStore
      .getState()
      .syncWithDevice('192.168.1.105', 8081, 'token-123', 'Desktop Server');

    expect(result).toEqual(mockSummary);
    expect(usePeerSyncStore.getState().lastSyncSummary).toEqual(mockSummary);
    expect(usePeerSyncStore.getState().lastSyncedAt).toBe('2026-11-03T12:00:00Z');
    expect(localStorage.getItem('sync_host_ip')).toBe('192.168.1.105');
    expect(localStorage.getItem('sync_host_token')).toBe('token-123');
  });

  it('reconnects once after an address change and remembers only a verified response', async () => {
    const savedHost = { ip: '192.168.1.5', port: 8081, token: 'old', name: 'My PC' };
    usePeerSyncStore.setState({ savedHost });
    vi.mocked(SyncClient.scanForCompanions).mockResolvedValueOnce([
      { name: 'Other', ip: '192.168.1.8', port: 8081 },
      { name: 'My_PC', ip: '192.168.1.9', port: 8081 },
    ]);
    vi.mocked(SyncClient.syncWithCompanion).mockRejectedValueOnce('Cannot reach desktop').mockResolvedValueOnce({
      host_device_name: 'My PC', received_books: 0, sent_books: 0, received_sessions: 0,
      sent_sessions: 0, timestamp: '2026-12-01T12:00:00Z', message: '',
    });
    const { autoResumeSync, forgetHost } = usePeerSyncStore.getState();
    await Promise.all([autoResumeSync(), autoResumeSync()]);
    expect(SyncClient.syncWithCompanion).toHaveBeenCalledTimes(2);
    expect(SyncClient.syncWithCompanion).toHaveBeenLastCalledWith('192.168.1.9', 8081, 'old');
    expect(localStorage.getItem('sync_host_ip')).toBe('192.168.1.9');
    await forgetHost();
    expect(SyncClient.forgetHost).toHaveBeenCalledOnce();
    expect(localStorage.getItem('sync_host_token')).toBeNull();
    expect(usePeerSyncStore.getState().savedHost).toBeNull();
  });

  it('respects disabled auto-sync, backs off on failure and allows a manual retry', async () => {
    const savedHost = { ip: '192.168.1.5', port: 8081, token: 'old' };
    usePeerSyncStore.setState({ savedHost, autoSyncEnabled: false });
    const { autoResumeSync, setAutoSyncEnabled, syncWithSavedHost } = usePeerSyncStore.getState();
    await autoResumeSync();
    expect(SyncClient.syncWithCompanion).not.toHaveBeenCalled();
    setAutoSyncEnabled(true);
    vi.mocked(SyncClient.syncWithCompanion).mockRejectedValue('Cannot reach desktop');
    await autoResumeSync();
    await autoResumeSync();
    expect(SyncClient.syncWithCompanion).toHaveBeenCalledOnce();
    expect(usePeerSyncStore.getState().lastError).toContain('firewall');
    await expect(syncWithSavedHost()).rejects.toBe('Cannot reach desktop');
    expect(SyncClient.syncWithCompanion).toHaveBeenCalledTimes(2);
  });

  it('toggles auto sync preference', () => {
    usePeerSyncStore.getState().setAutoSyncEnabled(false);
    expect(usePeerSyncStore.getState().autoSyncEnabled).toBe(false);
    expect(localStorage.getItem('shiori_peer_auto_sync')).toBe('false');

    usePeerSyncStore.getState().setAutoSyncEnabled(true);
    expect(usePeerSyncStore.getState().autoSyncEnabled).toBe(true);
    expect(localStorage.getItem('shiori_peer_auto_sync')).toBe('true');
  });
});

it('holds one Android multicast lock during overlapping scans and releases it after failure', async () => {
  const setScanning = vi.fn();
  vi.stubGlobal('ShioriDiscovery', { setScanning });
  try {
    vi.mocked(SyncClient.scanForCompanions).mockRejectedValueOnce(new Error('Unavailable'));
    const scan = usePeerSyncStore.getState().scanDevices;
    await Promise.all([scan(), scan()]);
    expect(setScanning.mock.calls).toEqual([[true], [false]]);
    expect(usePeerSyncStore.getState().isScanning).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
