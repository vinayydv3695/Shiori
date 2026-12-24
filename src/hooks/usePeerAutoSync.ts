import { useEffect } from 'react';
import { SyncClient } from '@/lib/sync';
import { usePeerSyncStore } from '@/store/peerSyncStore';
import { useReaderStore } from '@/store/readerStore';

export function usePeerAutoSync() {
  useEffect(() => {
    let mounted = true;
    let lastBackupDay = '';
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay = 1500) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (document.visibilityState !== 'visible') return;
        if (useReaderStore.getState().currentBookId == null) {
          // Keep local recovery available even when network sync is disabled.
          const day = new Date().toDateString();
          if (lastBackupDay !== day) {
            try {
              const backups = await SyncClient.ensureBackup();
              if (backups.length) lastBackupDay = day;
            } catch {
              // A failed backup is retried independently of network connectivity.
            }
          }
          if (mounted && navigator.onLine !== false && document.visibilityState === 'visible'
            && useReaderStore.getState().currentBookId == null) {
            await usePeerSyncStore.getState().autoResumeSync();
          }
        }
        const { retryAt } = usePeerSyncStore.getState();
        if (mounted) schedule(retryAt > Date.now() ? retryAt - Date.now() : 120_000);
      }, delay);
    };
    void usePeerSyncStore.getState().initStore().then(() => {
      if (mounted) schedule();
    });
    const resume = () => schedule();
    const online = () => {
      usePeerSyncStore.setState({ retryAt: 0 });
      schedule();
    };
    const unsubscribe = useReaderStore.subscribe((state, prev) => {
      if (prev.currentBookId != null && state.currentBookId == null) schedule();
    });
    const unsubscribeSync = usePeerSyncStore.subscribe((state, prev) => {
      if (!prev.autoSyncEnabled && state.autoSyncEnabled) schedule();
    });
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', online);
    return () => {
      mounted = false;
      clearTimeout(timer);
      unsubscribe();
      unsubscribeSync();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', online);
    };
  }, []);
}
