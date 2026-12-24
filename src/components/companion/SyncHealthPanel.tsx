import { useState } from 'react';
import { SyncClient, type SyncRevision } from '@/lib/sync';
import { useLibraryStore } from '@/store/libraryStore';
import { usePeerSyncStore } from '@/store/peerSyncStore';
import { toast } from '@/store/toastStore';

export function SyncHealthPanel({ desktop = false }: { desktop?: boolean }) {
  const { savedHost, lastError, isSyncing, forgetHost, autoSyncEnabled, setAutoSyncEnabled, syncWithSavedHost } = usePeerSyncStore();
  const [history, setHistory] = useState<SyncRevision[] | null>(null);
  const [confirm, setConfirm] = useState<number | 'forget' | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [backupFailed, setBackupFailed] = useState(false);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);

  async function load(id?: number) {
    setBusy(true);
    setConfirm(null);
    try {
      if (id != null) {
        await SyncClient.restore(id);
        toast.success('Earlier version restored. It will be shared on the next sync.');
        void useLibraryStore.getState().refreshLibrary();
      }
      setHistory(await SyncClient.listHistory());
      try {
        setDays(await SyncClient.ensureBackup());
        setBackupFailed(false);
      } catch {
        setBackupFailed(true);
      }
    } catch {
      toast.error('Could not access local sync history. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function recover() {
    setBusy(true);
    try {
      const count = await SyncClient.recoverBackup(selected);
      toast.success(count ? `Recovered ${count} entries.` : 'No missing entries for matching books.');
      void useLibraryStore.getState().refreshLibrary();
      setSelected('');
    } catch {
      toast.error('Recovery was incomplete. Check the library before trying again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2 text-xs border rounded-xl p-3">
      {lastError && <p role="status" className="text-destructive">{lastError}</p>}
      {desktop && savedHost && (
        <div className="flex items-center gap-3 flex-wrap">
          <span>{savedHost.name} · {savedHost.ip}:{savedHost.port}</span>
          <button type="button" className="text-primary" disabled={isSyncing || busy}
            onClick={() => void syncWithSavedHost().catch(() => undefined)}>Sync now</button>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={autoSyncEnabled} onChange={e => setAutoSyncEnabled(e.target.checked)} />
            Auto-sync while open
          </label>
        </div>
      )}
      <div className="flex justify-between gap-3 flex-wrap">
        <button type="button" className="font-medium text-primary" disabled={busy} aria-expanded={history !== null}
          onClick={() => history ? setHistory(null) : void load()}>
          {history ? 'Hide sync history' : 'Review and restore changes'}
        </button>
        {savedHost && <button type="button" disabled={isSyncing || busy}
          onClick={() => setConfirm('forget')}>Forget device</button>}
      </div>
      {confirm === 'forget' && <div className="flex flex-wrap gap-3">
        <span>Pair again to resume sync. Your books will stay on this device.</span>
        <button type="button" disabled={isSyncing} className="text-destructive" onClick={() => {
          setConfirm(null);
          void forgetHost();
        }}>Remove pairing</button>
        <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
      </div>}
      {history && <>
        <p className="text-muted-foreground">The newer edit wins. This device keeps up to 200 previous versions. Restoring saves the current version too.</p>
        <button type="button" disabled={busy} onClick={() => void load()}>Refresh history</button>
        {!history.length && <p>No overwritten positions or annotations on this device yet.</p>}
        <ul className="max-h-64 overflow-y-auto divide-y">
          {history.map(item => <li key={item.id} className="py-3 space-y-1 break-words">
            <strong>{item.title} · {item.kind}</strong>
            <p className="text-muted-foreground">{new Date(item.saved_at).toLocaleString()}</p>
            <p>Earlier · {item.previous || 'Empty'}</p>
            <p>Current · {item.current || 'Empty'}</p>
            {confirm === item.id ?
              <div className="flex gap-4">
                <button type="button" disabled={isSyncing || busy} className="text-primary" onClick={() => void load(item.id)}>Restore earlier version</button>
                <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
              </div> :
              <button type="button" disabled={isSyncing || busy} className="text-primary" onClick={() => setConfirm(item.id)}>Restore…</button>}
          </li>)}
        </ul>
        <h4 className="font-medium border-t pt-3">Daily backups</h4>
        <p className="text-muted-foreground">Keep seven local backups of progress, sessions and annotations. Recovery fills gaps for books in this library and keeps your current edits.</p>
        {backupFailed ? <p role="alert">Backup unavailable. Check free space and refresh.</p> :
          days.length ? <div className="flex gap-3 items-center flex-wrap">
            <select aria-label="Backup date" className="bg-background border rounded p-2" value={selected}
              onChange={e => setSelected(e.target.value)}>
              <option value="">Choose a date</option>
              {days.map(day => <option key={day} value={day}>{day}</option>)}
            </select>
            <button type="button" disabled={busy || isSyncing || !selected} className="text-primary disabled:opacity-50"
              onClick={() => void recover()}>Recover missing entries</button>
          </div> : <p>Your first backup will appear after you start reading.</p>}

      </>}
    </section>
  );
}
