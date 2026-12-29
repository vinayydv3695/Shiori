import { create } from 'zustand';
import { SyncClient, CompanionInstance, SyncResultSummary } from '@/lib/sync';
import { useLibraryStore } from '@/store/libraryStore';
import { toast } from '@/store/toastStore';

interface SavedHost {
  ip: string;
  port: number;
  token: string;
  name?: string;
}

interface PeerSyncState {
  discoveredDevices: CompanionInstance[];
  isScanning: boolean;
  isSyncing: boolean;
  savedHost: SavedHost | null;
  lastSyncedAt: string | null;
  lastSyncSummary: SyncResultSummary | null;
  autoSyncEnabled: boolean;
  isHostServerRunning: boolean;

  lastError: string | null;
  failures: number;
  retryAt: number;
  forgetHost: () => Promise<void>;
  // Actions
  initStore: () => Promise<void>;
  scanDevices: () => Promise<CompanionInstance[]>;
  syncWithDevice: (ip: string, port: number, token: string, name?: string, background?: boolean) => Promise<SyncResultSummary>;
  syncWithSavedHost: () => Promise<SyncResultSummary | null>;
  setAutoSyncEnabled: (enabled: boolean) => void;
  autoResumeSync: () => Promise<void>;
  checkServerStatus: () => Promise<boolean>;
}

// Pairing and automatic reconnection share a single multicast scan.
let activeScan: Promise<CompanionInstance[]> | null = null;

export const usePeerSyncStore = create<PeerSyncState>((set, get) => ({
  lastError: null,
  failures: 0,
  retryAt: 0,
  discoveredDevices: [],
  isScanning: false,
  isSyncing: false,
  savedHost: null,
  lastSyncedAt: null,
  lastSyncSummary: null,
  autoSyncEnabled: true,
  isHostServerRunning: false,

  initStore: async () => {
    try {
      const ip = localStorage.getItem('sync_host_ip');
      const portStr = localStorage.getItem('sync_host_port');
      const token = localStorage.getItem('sync_host_token');
      const name = localStorage.getItem('sync_host_name') || undefined;
      const lastSync = localStorage.getItem('sync_last_synced_at');
      const autoSyncPref = localStorage.getItem('shiori_peer_auto_sync');

      const savedHost = ip && token ? { ip, port: portStr ? parseInt(portStr, 10) : 8081, token, name } : null;
      const autoSyncEnabled = autoSyncPref !== null ? autoSyncPref === 'true' : true;

      set({
        savedHost,
        lastSyncedAt: lastSync,
        autoSyncEnabled,
      });

      // Check host server status
      try {
        const running = await SyncClient.getServerStatus();
        set({ isHostServerRunning: running });
      } catch {
        // Ignored on platforms without managed server
      }
    } catch (e) {
      console.warn('Failed to initialize peer sync store:', e);
    }
  },

  checkServerStatus: async () => {
    try {
      const running = await SyncClient.getServerStatus();
      set({ isHostServerRunning: running });
      return running;
    } catch {
      return false;
    }
  },

  scanDevices: () => {
    if (activeScan) return activeScan;
    const discovery = (window as Window & {
      ShioriDiscovery?: { setScanning: (active: boolean) => void };
    }).ShioriDiscovery;
    activeScan = Promise.resolve().then(async () => {
      try {
        discovery?.setScanning(true);
        const devices = await SyncClient.scanForCompanions();
        set({ discoveredDevices: devices });
        return devices;
      } catch (e) {
        console.error('Failed to scan for companion devices:', e);
        set({ discoveredDevices: [] });
        return [];
      } finally {
        activeScan = null;
        set({ isScanning: false });
        discovery?.setScanning(false);
      }
    });
    set({ isScanning: true });
    return activeScan;
  },

  forgetHost: async () => {
    if (get().isSyncing) return;
    set({ isSyncing: true });
    try {
      await SyncClient.forgetHost();
      for (const key of ['host_ip', 'host_port', 'host_name', 'host_token', 'last_synced_at']) {
        localStorage.removeItem('sync_' + key);
      }
      set({ savedHost: null, lastSyncedAt: null, lastSyncSummary: null, lastError: null, failures: 0, retryAt: 0 });
    } catch {
      toast.error('Could not remove the pairing. Try again.');
    } finally {
      set({ isSyncing: false });
    }
  },

  syncWithDevice: async (ip, port, token, name, background = false) => {
    if (get().isSyncing) throw new Error('Sync already in progress');
    if (!token) {
      throw new Error('Pairing token is required');
    }

    set({ isSyncing: true });
    try {
      let summary: SyncResultSummary | undefined;
      try {
        summary = await SyncClient.syncWithCompanion(ip, port, token);
      } catch (firstError) {
        const saved = get().savedHost;
        if (!saved?.name || saved.token !== token || saved.ip !== ip || saved.port !== port) throw firstError;
        // Discovery only suggests addresses. The native client verifies every response.
        const normalize = (value: string) => value.replaceAll(' ', '_').toLowerCase();
        const candidates = (await get().scanDevices()).filter(device =>
          normalize(device.name) === normalize(saved.name!) && (device.ip !== ip || device.port !== port));
        let error = firstError;
        for (const candidate of candidates.slice(0, 3)) {
          if (background && !get().autoSyncEnabled) break;
          try {
            summary = await SyncClient.syncWithCompanion(candidate.ip, candidate.port, token);
            ip = candidate.ip;
            port = candidate.port;
            break;
          } catch (e) {
            error = e;
          }
        }
        if (!summary) throw error;
      }

      // Persist paired host info
      const hostInfo: SavedHost = { ip, port, token, name: summary.host_device_name || name };
      localStorage.setItem('sync_host_ip', ip);
      localStorage.setItem('sync_host_port', port.toString());
      localStorage.setItem('sync_host_token', token);
      if (hostInfo.name) {
        localStorage.setItem('sync_host_name', hostInfo.name);
      } else {
        localStorage.removeItem('sync_host_name');
      }
      localStorage.setItem('sync_last_synced_at', summary.timestamp);

      set({
        lastError: null,
        failures: 0,
        retryAt: 0,
        savedHost: hostInfo,
        lastSyncedAt: summary.timestamp,
        lastSyncSummary: summary,
      });

      // Refresh library to instantly reflect updated reading progress and streaks
      if (!background || summary.received_books || summary.received_sessions) void useLibraryStore.getState().refreshLibrary();

      if (!background) toast.success(
        `Synced with ${summary.host_device_name || 'companion'}! ${summary.received_books} books & ${summary.received_sessions} sessions updated.`
      );

      return summary;
    } catch (e) {
      const failures = get().failures + 1;
      const reason = e instanceof Error ? e.message : String(e);
      const msg = /^(Pairing could|Update Shiori|Sync data exceeds|Invalid companion|Enter the IPv4)/.test(reason)
        ? reason
        : /reach|connection|timeout|timed out/i.test(reason)
          ? `Cannot reach ${ip}:${port}. Open Shiori on both devices, use the same Wi-Fi and check the desktop firewall.`
          : 'Could not merge reading data. Check both devices and retry.';
      set({ lastError: msg, failures, retryAt: Date.now() + Math.min(900_000, 30_000 * 2 ** (failures - 1)) });
      if (!background) toast.error(msg);
      throw e;
    } finally {
      set({ isSyncing: false });
    }
  },

  syncWithSavedHost: async () => {
    const { savedHost, syncWithDevice } = get();
    if (!savedHost) {
      toast.error('No paired companion device configured.');
      return null;
    }
    return syncWithDevice(savedHost.ip, savedHost.port, savedHost.token, savedHost.name);
  },

  setAutoSyncEnabled: (enabled: boolean) => {
    localStorage.setItem('shiori_peer_auto_sync', String(enabled));
    set({ autoSyncEnabled: enabled });
  },

  autoResumeSync: async () => {
    const { autoSyncEnabled, savedHost, isSyncing, retryAt, syncWithDevice } = get();
    if (!autoSyncEnabled || !savedHost || isSyncing || Date.now() < retryAt) return;
    try {
      await syncWithDevice(savedHost.ip, savedHost.port, savedHost.token, savedHost.name, true);
    } catch {
      // The settings panel shows the failure without interrupting reading.
    }
  },
}));
