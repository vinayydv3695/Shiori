import { useEffect } from 'react';
import { SyncClient } from '@/lib/sync';
import { usePeerSyncStore } from '@/store/peerSyncStore';
import { useReaderStore } from '@/store/readerStore';

export function usePeerAutoSync() {
  useEffect(() => {
    let mounted = true;
    let lastBackupDay = '';
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let pending = false;
    const idle = () => mounted && document.visibilityState === 'visible'
      && useReaderStore.getState().currentBookId == null;

    const schedule = (delay = 1500) => {
      clearTimeout(timer);
      if (!idle()) return; // Reader close and visibility changes wake us up.
      if (running) {
        pending = true;
        return;
      }
      timer = setTimeout(async () => {
        if (!idle()) return;
        running = true;
        try {
          // Keep local recovery available even when network sync is disabled.
          const day = new Date().toDateString();
          if (lastBackupDay !== day) {
            try {
              const backups = await SyncClient.ensureBackup();
              if (backups.length) lastBackupDay = day;
            } catch {
              // Retry on the next idle cycle.
            }
          }
          if (idle() && navigator.onLine !== false) {
            // Changes during backup are covered by the sync about to start.
            pending = false;
            await usePeerSyncStore.getState().autoResumeSync();
          }
        } finally {
          running = false;
          const { retryAt } = usePeerSyncStore.getState();
          const wait = retryAt - Date.now();
          // Do not overwrite a reader-close or reconnect during an in-flight sync.
          schedule(pending ? 1500 : wait > 0 ? wait : 120_000);
          pending = false;
        }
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
