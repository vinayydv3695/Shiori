import { sourceMessage } from '@/lib/onlineReliability';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { listen } from '@tauri-apps/api/event';
import { useDownloadQueueUI } from '@/components/online/DownloadQueuePanel';
import { useToastStore } from './toastStore';
import type { SourceDownloadJob } from '@/lib/tauri';

/** Buckets of an import result that matter for post-import feedback. */
interface ImportOutcome {
  success: string[];
  duplicates: string[];
  previouslyDeleted?: string[];
}

/**
 * Surface explicit feedback for an online import that produced no new
 * library entry. Without this, a duplicate or tombstoned file only shows the
 * download reaching 100% and then nothing — a silent failure. Success/failure
 * toasts stay with the callers; this only adds info toasts for the
 * duplicate/tombstone cases they don't cover.
 */
export function showImportOutcomeFeedback(result: ImportOutcome, title?: string): void {
  const { addToast } = useToastStore.getState();

  if (result.success.length === 0 && result.duplicates.length > 0) {
    addToast({
      title: 'Already in your library',
      description: title
        ? `"${title}" is already in your library.`
        : 'This book is already in your library.',
      variant: 'info',
      duration: 5000,
    });
  }

  const tombstoned = result.previouslyDeleted?.length ?? 0;
  if (tombstoned > 0) {
    addToast({
      title: tombstoned === 1 ? 'Previously deleted' : `${tombstoned} files previously deleted`,
      description: `Skipped ${tombstoned} file${tombstoned === 1 ? '' : 's'} that ${tombstoned === 1 ? 'was' : 'were'} previously deleted from your library. Re-import from the library dialog to restore it.`,
      variant: 'info',
      duration: 5000,
    });
  }
}

export interface DownloadProgress {
  libraryPath?: string;
  target_id: string; // url or id
  status: 'queued' | 'resolving' | 'downloading' | 'paused' | 'assembling' | 'importing' | 'completed' | 'error' | 'cancelled';
  downloaded_bytes: number;
  total_bytes: number | null;
  /** Optional human-readable title, registered by the frontend when a download starts. */
  title?: string;
  /** Measurement unit, e.g. 'bytes' (default) or 'pages' for manga */
  unit?: 'bytes' | 'pages' | 'chapters';
  /** Failure message set when the backend emits `download_failed`. */
  error?: string;
  /** Download command returned a file path; completion waits for library import. */
  managedImport?: boolean;
  jobType?: 'serialEpub';
  jobId?: string;
  sourceId?: string;
  contentId?: string;
  reason?: string | null;
  verificationUrl?: string | null;
}

interface OnlineDownloadStore {
  downloads: Record<string, DownloadProgress>;
  setDownload: (id: string, progress: DownloadProgress) => void;
  /** Remember the book title for a target id (merged, never clobbers progress). */
  registerDownload: (id: string, title: string, unit?: 'bytes' | 'pages' | 'chapters', managedImport?: boolean) => void;
  finishChapterFailure: (id: string, reason: string, cancelled: boolean) => void;
  clearDownload: (id: string) => void;
  initializeListeners: () => void;
  setSourceDownloadJob: (job: SourceDownloadJob) => void;
  restoreSourceDownloadJobs: (jobs: SourceDownloadJob[]) => void;
}

let listenersInitialized = false;

const downloadJobProgress = (job: SourceDownloadJob): DownloadProgress => ({
  target_id: job.jobId,
  libraryPath: job.libraryPath,
  status: job.status,
  downloaded_bytes: job.completedUnits,
  total_bytes: job.totalUnits,
  title: job.title,
  unit: 'chapters',
  jobType: 'serialEpub',
  jobId: job.jobId,
  sourceId: job.sourceId,
  contentId: job.contentId,
  reason: job.reason,
  error: job.status === 'error' ? job.reason || 'Download failed.' : undefined,
  verificationUrl: job.verificationUrl,
});

export const useOnlineDownloadStore = create<OnlineDownloadStore>()(
  persist(
    (set, get) => ({
      downloads: {},
      setDownload: (id, progress) =>
        set((state) => ({
          downloads: {
            ...state.downloads,
            [id]: progress,
          },
        })),
      setSourceDownloadJob: (job) => set((state) => ({
        downloads: {
          ...state.downloads,
          [job.jobId]: downloadJobProgress(job),
        },
      })),
      restoreSourceDownloadJobs: (jobs) => set((state) => {
        const downloads = { ...state.downloads };
        for (const job of jobs) {
          downloads[job.jobId] = downloadJobProgress(job);
        }
        return { downloads };
      }),
      registerDownload: (id, title, unit = 'bytes', managedImport = false) =>
        set((state) => {
          const existing = state.downloads[id];
          if (!existing || existing.status !== 'downloading') {
            setTimeout(() => {
              useToastStore.getState().addToast({
                title: `Started downloading "${title}"`,
                description: 'Track download progress in your queue.',
                variant: 'info',
                duration: 5000,
                action: {
                  label: 'View Queue',
                  onClick: () => useDownloadQueueUI.getState().setOpen(true),
                },
              });
            }, 0);
          }
          return {
            downloads: {
              ...state.downloads,
              [id]: existing?.status === 'downloading'
                ? { ...existing, title, unit, managedImport }
                : {
                    target_id: id,
                    status: 'downloading',
                    downloaded_bytes: 0,
                    total_bytes: null,
                    title,
                    unit,
                    managedImport,
                  },
            },
          };
        }),
      finishChapterFailure: (id, reason, cancelled) => set((state) => {
        const chapter = state.downloads[id];
        if (!chapter) return state;
        const updated: DownloadProgress = {
          ...chapter, managedImport: true,
          status: cancelled ? 'cancelled' : 'error',
          error: cancelled ? undefined : reason,
        };
        return { downloads: { ...state.downloads, [id]: updated } };
      }),
      clearDownload: (id) =>
        set((state) => {
          const newDownloads = { ...state.downloads };
          delete newDownloads[id];
          return { downloads: newDownloads };
        }),
      initializeListeners: () => {
        if (listenersInitialized) return;
        listenersInitialized = true;

        // Clean up any stale active downloads on app launch if the app was restarted mid-download
        set((state) => {
          let hasStale = false;
          const updated = { ...state.downloads };
          for (const [id, item] of Object.entries(updated)) {
            if (['queued', 'resolving', 'downloading', 'assembling', 'importing'].includes(item.status)) {
              hasStale = true;
              updated[id] = { ...item, status: 'error' };
            }
          }
          return hasStale ? { downloads: updated } : state;
        });

        listen<Omit<DownloadProgress, 'status'> & { status: string }>('online-book-download-progress', (event) => {
          const payload = event.payload;
          const previous = useOnlineDownloadStore.getState().downloads[payload.target_id];
          if (previous?.managedImport && ['completed', 'error'].includes(previous.status)) return;
          set((state) => ({
            downloads: {
              ...state.downloads,
              [payload.target_id]: {
                ...payload,
                status: payload.status === 'failed'
                  ? 'error'
                  : payload.status === 'completed'
                    ? state.downloads[payload.target_id]?.managedImport ? 'importing' : 'completed'
                    : payload.status === 'resolving' ? 'resolving' : 'downloading',
                title: state.downloads[payload.target_id]?.title || payload.title,
                unit: 'bytes',
                managedImport: state.downloads[payload.target_id]?.managedImport,
                error: payload.status === 'failed' ? payload.error || 'Download failed.' : undefined,
              },
            },
          }));
        });

        // Managed imports own their final status, including transient retries.
        listen<{ title: string; error: string }>('download_failed', (event) => {
          const { title } = event.payload;
          const error = sourceMessage(event.payload.error);
          if (!Object.values(get().downloads).some(item => !item.managedImport && item.title === title)) return;
          set((state) => {
            const updated = { ...state.downloads };
            let changed = false;
            for (const [id, item] of Object.entries(updated)) {
              if (!item.managedImport && ['resolving', 'downloading', 'importing'].includes(item.status) && item.title === title) {
                updated[id] = { ...item, status: 'error', error };
                changed = true;
              }
            }
            return changed ? { downloads: updated } : state;
          });
          setTimeout(() => {
            useToastStore.getState().addToast({
              title: 'Download failed',
              description: error,
              variant: 'error',
              duration: 5000,
            });
          }, 0);
        });

        listen<{
          chapter_id: string;
          chapter_title: string;
          pages_downloaded: number;
          total_pages: number;
        }>('online-manga-download-progress', (event) => {
          const payload = event.payload;
          const isDone = payload.pages_downloaded >= payload.total_pages && payload.total_pages > 0;
          set((state) => {
            const currentItem = state.downloads[payload.chapter_id];
            if (currentItem?.managedImport && ['completed', 'error', 'cancelled'].includes(currentItem.status)) return state;
            return {
              downloads: {
                ...state.downloads,
                [payload.chapter_id]: {
                  target_id: payload.chapter_id,
                  status: isDone ? (currentItem?.managedImport ? 'importing' : 'completed') : 'downloading',
                  managedImport: currentItem?.managedImport,
                  downloaded_bytes: payload.pages_downloaded,
                  total_bytes: payload.total_pages,
                  title: currentItem?.title || payload.chapter_title,
                  unit: 'pages',
                },
              },
            };
          });
        });
      },
    }),
    {
      name: 'shiori_online_downloads',
      storage: createJSONStorage(() => localStorage),
    }
  )
);
