import { CheckCircle2, AlertCircle, Loader2, BookOpen, X, XCircle, Pause, Play, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DownloadProgress } from '@/store/onlineDownloadStore';

interface DownloadProgressBarProps {
  bookTitle: string;
  progress: DownloadProgress | undefined;
  onOpen?: () => void;
  onClear?: () => void;
  /** Cancel an in-flight manga chapter download (F9); partial pages are kept for resume. */
  onCancel?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onVerify?: () => void;
}

/** Format bytes as "X.X MB" (1 decimal). */
function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function DownloadProgressBar({ bookTitle, progress, onOpen, onClear, onCancel, onPause, onResume, onVerify }: DownloadProgressBarProps) {
  if (!progress) return null;

  const hasTotal = progress.total_bytes !== null && progress.total_bytes > 0;
  const totalBytes = progress.total_bytes;
  const percent = hasTotal && totalBytes !== null
    ? Math.min(100, Math.round((progress.downloaded_bytes / totalBytes) * 100))
    : null;

  const isPages = progress.unit === 'pages';

  const downloaded = isPages || progress.unit === 'chapters' ? `${progress.downloaded_bytes}` : formatMb(progress.downloaded_bytes);
  const total = totalBytes !== null ? (isPages || progress.unit === 'chapters' ? `${totalBytes}` : formatMb(totalBytes)) : null;

  const isDone = progress.status === 'completed';
  const isError = progress.status === 'error';
  const isCancelled = progress.status === 'cancelled';
  const isActive = ['queued', 'resolving', 'downloading', 'assembling', 'importing'].includes(progress.status);
  const isPaused = progress.status === 'paused';
  const isChapters = progress.unit === 'chapters';

  return (
    <div className="p-4 rounded-2xl bg-card/90 border border-border/60 hover:border-primary/40 transition-all duration-300 shadow-sm backdrop-blur-xl group">
      <div className="flex items-center justify-between gap-3 mb-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-8 h-8 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 shadow-xs">
            <BookOpen className="w-4 h-4 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-foreground truncate">{bookTitle}</p>
            <span
              className={cn(
                'text-[10px] font-semibold tracking-tight block mt-0.5',
                isDone ? 'text-emerald-500' : isError ? 'text-destructive' : isCancelled ? 'text-amber-500' : 'text-muted-foreground'
              )}
            >
              {isDone
                ? 'Added to library'
                : isError
                  ? (progress.error || 'Download failed')
                  : isCancelled
                    ? 'Cancelled — download again to resume'
                    : progress.status === 'resolving'
                      ? 'Finding a download source…'
                    : progress.status === 'importing'
                        ? 'Adding to your library…'
                        : progress.status === 'assembling'
                          ? 'Building EPUB…'
                          : progress.status === 'paused'
                            ? (progress.reason || 'Paused — resume when ready')
                            : progress.status === 'queued' ? 'Queued…'
                    : isPages
                      ? progress.reason || (hasTotal ? `Downloading page ${progress.downloaded_bytes} of ${totalBytes}…` : 'Fetching chapter pages…')
                      : 'Downloading…'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isDone ? (
            <div className="flex items-center gap-1 text-[10px] font-extrabold text-emerald-500 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Done</span>
            </div>
          ) : isError ? (
            <div className="flex items-center gap-1 text-[10px] font-extrabold text-destructive bg-destructive/10 px-2.5 py-1 rounded-full border border-destructive/20">
              <AlertCircle className="w-3.5 h-3.5" />
              <span>Failed</span>
            </div>
          ) : isCancelled ? (
            <div className="flex items-center gap-1 text-[10px] font-extrabold text-amber-500 bg-amber-500/10 px-2.5 py-1 rounded-full border border-amber-500/20">
              <XCircle className="w-3.5 h-3.5" />
              <span>Cancelled</span>
            </div>
          ) : isActive || isPaused ? (
            <div className="flex items-center gap-1.5 text-[10px] font-extrabold text-primary bg-primary/10 px-2.5 py-1 rounded-full border border-primary/20">
              {isPaused ? <Pause className="w-3 h-3" /> : <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{progress.status === 'paused' ? 'Paused' : progress.status === 'importing' ? 'Importing' : progress.status === 'assembling' ? 'Building EPUB' : percent !== null ? `${percent}%` : 'Active'}</span>
            </div>
          ) : null}

          {isDone && onOpen && (
            <button type="button" onClick={onOpen} aria-label={`Open ${bookTitle}`}
              className="min-h-11 rounded-xl px-3 text-xs font-semibold bg-primary text-primary-foreground">Open</button>
          )}
          {onPause && (
            <button onClick={onPause} aria-label="Pause download" title="Pause download" className="w-9 h-9 rounded-xl flex items-center justify-center text-muted-foreground/60 hover:text-foreground hover:bg-secondary transition-colors cursor-pointer">
              <Pause className="w-3.5 h-3.5" />
            </button>
          )}
          {onResume && (
            <button onClick={onResume} aria-label="Resume download" title="Resume download" className="w-9 h-9 rounded-xl flex items-center justify-center text-muted-foreground/60 hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer">
              <Play className="w-3.5 h-3.5" />
            </button>
          )}
          {onVerify && (
            <button onClick={onVerify} aria-label="Verify source" title="Verify source" className="w-9 h-9 rounded-xl flex items-center justify-center text-amber-500 hover:bg-amber-500/10 transition-colors cursor-pointer">
              <ShieldCheck className="w-3.5 h-3.5" />
            </button>
          )}
          {(isActive || isPaused) && onCancel && (
            <button
              onClick={onCancel}
              aria-label="Cancel download"
              className="w-9 h-9 rounded-xl flex items-center justify-center text-muted-foreground/60 hover:text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {(isDone || isError || isCancelled) && onClear && (
            <button
              onClick={onClear}
              aria-label="Dismiss item"
              className="p-1 rounded-full text-muted-foreground/60 hover:text-foreground hover:bg-secondary/80 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Track */}
      <div
        data-testid="download-progress-bar"
        className="h-1.5 rounded-full bg-secondary overflow-hidden border border-border/40"
      >
        {isDone ? (
          <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: '100%' }} />
        ) : isError ? (
          <div className="h-full rounded-full bg-destructive" style={{ width: '100%' }} />
        ) : isCancelled ? (
          <div className="h-full rounded-full bg-amber-500 transition-all duration-300" style={{ width: `${percent ?? 100}%` }} />
        ) : percent !== null ? (
          <div
            className="h-full rounded-full bg-primary shadow-sm shadow-primary/30 transition-all duration-300 ease-out"
            style={{ width: `${percent}%` }}
          />
        ) : (
          <div className="h-full w-1/3 rounded-full bg-primary animate-pulse" />
        )}
      </div>

      <div className="flex items-center justify-between mt-2 text-[10px] text-muted-foreground font-semibold">
        <span className="tabular-nums">
          {isChapters
            ? `${downloaded}${total ? ` / ${total}` : ''} chapters`
            : isPages
            ? (isDone ? `${totalBytes || downloaded} pages` : hasTotal ? `${downloaded} / ${total} pages` : 'Connecting…')
            : progress.status === 'resolving' ? 'Resolving LibGen link…'
              : progress.status === 'importing' ? 'Finishing library import…'
                : isDone ? `${downloaded} MB` : total ? `${downloaded} MB / ${total} MB` : `${downloaded} MB`}
        </span>
        {progress.status === 'downloading' && percent !== null && (
          <span className="font-bold text-primary">{percent}%</span>
        )}
      </div>
    </div>
  );
}
