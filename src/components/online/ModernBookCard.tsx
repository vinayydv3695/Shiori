import { useState, useEffect, useRef, memo } from 'react';
import { cardStatus, openImportedBook } from './downloadActions';
import { CheckCircle2, AlertCircle, Download, BookOpen, Search, List, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useOnlineDownloadStore } from '@/store/onlineDownloadStore';
import { getProxyUrl } from '@/lib/tauri';
import { FallbackBookCover } from '@/components/library/FallbackBookCover';
import {
  ensureCoverHostReady,
  inferCoverSourceId,
  isCoverHostCoolingDown,
  recordCoverHostFailure,
  recordCoverHostSuccess,
  requiresColdHostProbe,
} from '@/online-books/coverHostHealth';

interface ModernBookCardProps {
  sourceId?: string;
  id: string; // The URL or unique ID for the book
  title: string;
  coverUrl?: string;
  author?: string;
  format?: string;
  year?: number;
  onClick?: () => void;
  action?: 'Download' | 'Find editions' | 'Chapters' | 'Download EPUB';
  onAction?: () => void;
  onFindGutenberg?: () => void;
  downloadId?: string;
  serialId?: string;
  sourceLabel?: string;
  scrollRoot?: HTMLElement | null;
}

function cleanBookTitle(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/;\s*or,\s*.*$/i, '')
    .replace(/:\s+A Romance.*$/i, '')
    .replace(/\s*\([^)]*edition[^)]*\)/gi, '')
    .trim();
}

function formatAuthorName(raw?: string): string | undefined {
  if (!raw || raw === 'Unknown Author') return undefined;
  const trimmed = raw.trim();
  if (trimmed.includes(',')) {
    const parts = trimmed.split(',').map((p) => p.trim());
    if (parts.length === 2) {
      return `${parts[1]} ${parts[0]}`;
    }
  }
  return trimmed;
}

export const ModernBookCard = memo(function ModernBookCard({
  id,
  sourceId: providerSourceId,
  title,
  coverUrl,
  author,
  format,
  year,
  onClick, action, onAction, onFindGutenberg, downloadId, serialId, sourceLabel,
  scrollRoot,
}: ModernBookCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [proxyUrl, setProxyUrl] = useState<string | null>(null);
  const fallbackAttempted = useRef('');
  
  const downloadState = useOnlineDownloadStore((state) => {
    if (action === 'Chapters' || action === 'Find editions') return undefined;
    const direct = state.downloads[downloadId ?? id];
    if (direct || !serialId) return direct;
    return Object.values(state.downloads).find(item =>
      item.jobType === 'serialEpub' && item.sourceId === providerSourceId && item.contentId === serialId);
  });
  const label = cardStatus(downloadState) ?? action;
  const disabled = !!downloadState && !['Open','Retry'].includes(label ?? '');
  const Icon = label === 'Open' ? BookOpen : label === 'Retry' ? RotateCcw :
    action === 'Chapters' ? List : action === 'Find editions' ? Search : Download;

  const cleanedTitle = cleanBookTitle(title);
  const cleanedAuthor = formatAuthorName(author);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsVisible(true);
            observer.disconnect();
            break;
          }
        }
      },
      { root: scrollRoot ?? null, rootMargin: '250px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!coverUrl) {
      setProxyUrl(null);
      return;
    }

    const inferredSourceId = inferCoverSourceId(coverUrl);
    const effectiveSourceId = providerSourceId || inferredSourceId;
    const resolvedUrl = effectiveSourceId
      ? getProxyUrl(effectiveSourceId, coverUrl)
      : coverUrl;

    if (isCoverHostCoolingDown(resolvedUrl)) {
      setProxyUrl(null);
      setImgError(true);
      setImgLoaded(false);
      return;
    }

    if (!isVisible) {
      // Never pre-populate an unprobed cover URL while offscreen; otherwise flipping
      // isVisible to true would emit an unprobed <img> request before ensureCoverHostReady runs.
      setProxyUrl(null);
      setImgError(false);
      setImgLoaded(false);
      return;
    }

    if (requiresColdHostProbe(resolvedUrl)) {
      let active = true;
      setProxyUrl(null);
      setImgError(false);
      setImgLoaded(false);
      void ensureCoverHostReady(resolvedUrl).then((ready) => {
        if (!active) return;
        if (ready) {
          setProxyUrl(resolvedUrl);
          setImgError(false);
          setImgLoaded(false);
        } else {
          setProxyUrl(null);
          setImgError(true);
          setImgLoaded(false);
        }
      });
      return () => { active = false; };
    }

    setProxyUrl(resolvedUrl);
    setImgError(false);
    setImgLoaded(false);
  }, [coverUrl, providerSourceId, isVisible]);

  // When image fails or coverUrl is missing, attempt fallback cover resolution via OpenLibrary/Google Books
  useEffect(() => {
    if (!isVisible || (!imgError && coverUrl)) return;
    const key = `${id}:${coverUrl ?? ''}:${title}:${author ?? ''}`;
    if (fallbackAttempted.current === key) return;
    fallbackAttempted.current = key;
    
    let active = true;

    import('@/online-books/openlibrary/api').then(({ fetchCoverForBook }) => {
      fetchCoverForBook(title, author).then((fallbackUrl) => {
        if (!active) return;
        if (fallbackUrl && fallbackUrl !== coverUrl && !isCoverHostCoolingDown(fallbackUrl)) {
          setProxyUrl(fallbackUrl);
          setImgError(false);
          setImgLoaded(false);
        }
      });
    });

    return () => { active = false; };
  }, [id, coverUrl, imgError, title, author, isVisible]);

  const progressPercent = downloadState?.total_bytes && downloadState.total_bytes > 0 
    ? Math.min(100, Math.round((downloadState.downloaded_bytes / downloadState.total_bytes) * 100))
    : null;

  return (
    <div 
      ref={cardRef}
      onClick={onClick}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={(event) => {
        if (event.currentTarget === event.target && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onClick?.();
        }
      }}
      className={cn(
        "group relative flex flex-col h-full rounded-xl sm:rounded-2xl overflow-hidden cursor-pointer select-none",
        "bg-card/90 border border-border/50 hover:border-primary/40 shadow-2xs hover:shadow-md",
        "transition-all duration-300 hover:-translate-y-1 active:scale-[0.98]"
      )}
    >
      {/* Cover Container */}
      <div className="relative w-full aspect-[2/3] overflow-hidden bg-secondary/30">
        {(!imgLoaded && !imgError && proxyUrl) && (
          <div className="absolute inset-0 bg-muted/40 animate-pulse" />
        )}

        {proxyUrl && !imgError ? (
          <>
            <img
              src={isVisible ? proxyUrl : undefined}
              alt={cleanedTitle}
              className={cn(
                "w-full h-full object-cover transition-all duration-500",
                imgLoaded ? "opacity-100 scale-100" : "opacity-0 scale-105",
                "group-hover:scale-105"
              )}
              loading="lazy"
              decoding="async"
              onLoad={() => {
                recordCoverHostSuccess(proxyUrl);
                setImgLoaded(true);
              }}
              onError={() => {
                recordCoverHostFailure(proxyUrl);
                setImgError(true);
              }}
            />
            {/* Subtle sheen highlight on hover */}
            <div className="absolute inset-0 bg-gradient-to-tr from-transparent via-transparent to-white/15 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
          </>
        ) : (
          <FallbackBookCover
            title={cleanedTitle}
            author={cleanedAuthor}
            format={format || 'epub'}
            coverSize="medium"
          />
        )}

        {/* Top Badges (Format / Year) */}
        {(format || year) && (
          <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none z-10">
            {format ? (
              <span className="px-2 py-0.5 rounded-full bg-background/85 backdrop-blur-md border border-border/50 text-[8px] sm:text-[9px] font-extrabold uppercase text-foreground tracking-wider shadow-2xs">
                {format}
              </span>
            ) : <span />}
            {year && (
              <span className="px-2 py-0.5 rounded-full bg-background/85 backdrop-blur-md border border-border/50 text-[8px] sm:text-[9px] font-bold text-muted-foreground shadow-2xs">
                {year}
              </span>
            )}
          </div>
        )}

        {/* Download State Badges & Overlays */}
        {downloadState && (
          <>
            {downloadState.status === 'downloading' && (
              <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] flex flex-col items-center justify-center z-30">
                <div className="relative w-10 h-10 flex items-center justify-center">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 36 36">
                    <path
                      className="text-white/20"
                      strokeWidth="3.5"
                      stroke="currentColor"
                      fill="none"
                      d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    />
                    {progressPercent !== null ? (
                      <path
                        className="text-primary transition-all duration-300 ease-out"
                        strokeDasharray={`${progressPercent}, 100`}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        stroke="currentColor"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                    ) : (
                      <path
                        className="text-primary animate-spin"
                        strokeDasharray="25, 100"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        stroke="currentColor"
                        fill="none"
                        d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                      />
                    )}
                  </svg>
                  <div className="absolute text-white text-[10px] font-extrabold">
                    {progressPercent !== null ? `${progressPercent}%` : '...'}
                  </div>
                </div>
              </div>
            )}
            
            {downloadState.status === 'completed' && (
              <div className="absolute top-2 right-2 z-20 pointer-events-none">
                <span className="p-1 rounded-full bg-emerald-500 text-white shadow-xs flex items-center justify-center">
                  <CheckCircle2 className="w-3 h-3 stroke-[2.5]" />
                </span>
              </div>
            )}
            
            {downloadState.status === 'error' && (
              <div className="absolute top-2 right-2 z-20 pointer-events-none">
                <span className="p-1 rounded-full bg-destructive text-white shadow-xs flex items-center justify-center">
                  <AlertCircle className="w-3 h-3 stroke-[2.5]" />
                </span>
              </div>
            )}
          </>
        )}

        {/* ── Info Strip (Tachiyomi Style) ──
            Only rendered when the cover image is loaded.
            When FallbackBookCover is shown, title & author are already
            displayed on the book cover jacket, so this is omitted to avoid duplicate text.
        */}
        {proxyUrl && !imgError && imgLoaded && (
          <div className="absolute bottom-0 inset-x-0 z-10 flex flex-col justify-end bg-gradient-to-t from-black/85 via-black/45 to-transparent px-2.5 sm:px-3 pt-8 pb-2 sm:pb-2.5 text-white pointer-events-none">
            <h3 className="font-bold leading-snug line-clamp-2 text-white text-xs sm:text-[13px] drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
              {cleanedTitle}
            </h3>
            {cleanedAuthor && (
              <p className="truncate text-white/80 font-medium text-[10px] sm:text-[11px] mt-0.5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
                {cleanedAuthor}
              </p>
            )}
          </div>
        )}
      </div>
      {action && (
        <div className="mt-auto px-2 pb-2 pt-1.5">
          {sourceLabel && <div className="mb-1.5 truncate px-1 text-[11px] font-medium text-muted-foreground">{sourceLabel}</div>}
          <button type="button" disabled={disabled} aria-label={`${label} · ${cleanedTitle}`}
            title={downloadState?.error ?? label}
            className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg bg-primary/10 px-1 text-xs font-semibold text-primary transition-colors hover:bg-primary hover:text-primary-foreground disabled:cursor-wait disabled:bg-secondary disabled:text-muted-foreground"
            onClick={(event) => {
              event.stopPropagation();
              if (label === 'Open' && downloadState?.libraryPath) {
                void openImportedBook(downloadState.libraryPath);
              } else (onAction ?? onClick)?.();
            }}>
            {!disabled && <Icon className="size-3.5 shrink-0" aria-hidden />}
            {label}
          </button>
          {downloadState?.status === 'error' && onFindGutenberg && (
            <button type="button"
              className="mt-1 min-h-[44px] w-full rounded-lg px-1 text-xs font-semibold text-primary hover:bg-primary/10"
              onClick={(event) => {
                event.stopPropagation();
                onFindGutenberg();
              }}>
              Search Gutenberg
            </button>
          )}
        </div>
      )}
    </div>
  );
});
