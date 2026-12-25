import { chapterNumber, seriesKey, useMangaFollowStore } from '@/store/mangaFollowStore';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { BookOpen, Play, Bookmark, BookmarkCheck, ArrowLeft, Search, Star, FileText, Globe, BookDown, X, Download, Check, Loader2, ChevronDown, ArrowUpDown } from 'lucide-react';
import DOMPurify from 'dompurify';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AppTooltip } from '@/components/ui/tooltip';
import { useVirtualizer } from '@tanstack/react-virtual';
import { fetchWithRetry, cn } from '@/lib/utils';
import { getProxyUrl, isAndroid } from '@/lib/tauri';
import { ChapterDownloadStatusIcon } from './ChapterDownloadStatusIcon';
import {
  chapterDisplayLabel,
  formatChapterTitle,
  type ChapterDownloadStatusMap,
  groupChaptersIntoVolumes,
  type VolumeGroup,
} from './mangaDownloadUtils';

export interface UnifiedChapter {
  id: string;
  volume: string;
  chapter: string;
  title: string;
  scanlationGroup?: string;
  pages?: number;
  sourceType: 'mangadex' | 'plugin';
  originalChapter: any;
  date?: string; 
}

function getVolumeDownloadStatus(
  chapters: UnifiedChapter[],
  statusMap?: ChapterDownloadStatusMap
): {
  isAllDone: boolean;
  isDownloading: boolean;
  doneCount: number;
  totalCount: number;
} {
  if (!chapters.length) return { isAllDone: false, isDownloading: false, doneCount: 0, totalCount: 0 };
  let doneCount = 0;
  let isDownloading = false;
  for (const ch of chapters) {
    const s = statusMap?.[ch.id];
    if (s === 'done') doneCount++;
    else if (s === 'downloading' || s === 'queued') isDownloading = true;
  }
  return {
    isAllDone: doneCount === chapters.length,
    isDownloading,
    doneCount,
    totalCount: chapters.length,
  };
}

interface OnlineMangaDetailViewProps {
  title: string;
  coverUrl?: string;
  description?: string;
  author?: string;
  status?: string;
  year?: number | string;
  genres?: string[];
  rating?: string;

  chaptersLoading: boolean;
  chaptersError: string | null;
  unifiedChapters: UnifiedChapter[];
  sourceId?: string;
  contentId?: string;

  relatedManga?: any[];
  recommendedManga?: any[];

  onBack: () => void;
  onReadChapter: (chapter: UnifiedChapter) => void;
  onSaveToLibrary?: () => Promise<void>;
  isInLibrary?: boolean;
  lastReadChapterId?: string;

  onMangaClick?: (mangaId: string) => void;
  /** Per-chapter download lifecycle status, keyed by chapter id. */
  chapterDownloadStatus?: ChapterDownloadStatusMap;
  /** Download a single chapter from its row button. */
  onDownloadChapter?: (chapter: UnifiedChapter) => void;
  /** Download multiple chapters in batch (e.g. for an entire volume). */
  onDownloadChapters?: (chapters: UnifiedChapter[]) => void;
  /** Download the whole manga (header "Download Manga" button). */
  onDownloadAll?: () => void;
  /** Retry loading chapters after a failure. */
  onRetryChapters?: () => void;
  /** Launch interactive browser verification when a Cloudflare challenge blocks chapters. */
  onVerifyCf?: () => void;
  cfVerifying?: boolean;
}

export function OnlineMangaDetailView({
  title,
  coverUrl,
  description,
  author,
  status,
  year,
  genres,
  rating,
  chaptersLoading,
  chaptersError,
  unifiedChapters,
  sourceId,
  contentId,
  relatedManga,
  recommendedManga,
  onBack,
  onReadChapter,
  onSaveToLibrary,
  isInLibrary,
  lastReadChapterId,
  onMangaClick,
  chapterDownloadStatus,
  onDownloadChapter,
  onDownloadChapters,
  onDownloadAll,
  onRetryChapters,
  onVerifyCf,
  cfVerifying = false,
}: OnlineMangaDetailViewProps) {
  const followed = useMangaFollowStore(s => s.series[seriesKey(sourceId ?? '', contentId ?? '')]);
  const latest = unifiedChapters.reduce((max, ch) => Math.max(max, chapterNumber(ch.chapter) ?? -Infinity), -Infinity);
  const offline = unifiedChapters.filter(ch => chapterDownloadStatus?.[ch.id] === 'done').length;
  const tools = sourceId && contentId && !chaptersLoading && (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 mb-2 text-sm">
      <label className="flex gap-2 items-center min-h-10 cursor-pointer">
        <input type="checkbox" className="size-4 accent-primary" checked={!!followed?.watch}
          disabled={!followed?.watch && !Number.isFinite(latest)}
          onChange={e => useMangaFollowStore.getState().update({ sourceId, contentId, title,
            watch: e.target.checked, latest: Number.isFinite(latest) ? latest : followed?.latest })} />
        Notify about updates
      </label>
      <label className="flex gap-2 items-center min-h-10 cursor-pointer">
        <input type="checkbox" className="size-4 accent-primary" checked={!!followed?.autoNext}
          disabled={!followed?.autoNext && !Number.isFinite(latest)}
          onChange={e => useMangaFollowStore.getState().update({ sourceId, contentId, title, autoNext: e.target.checked })} />
        Download next chapter when reading
      </label>
      <span className="text-muted-foreground">{offline} available offline</span>
    </div>
  );
  const parentRef = useRef<HTMLDivElement>(null);

  const [resumeChapterId, setResumeChapterId] = useState<string | null>(null);

  useEffect(() => {
    if (sourceId && contentId) {
      const progressKey = `online:${sourceId}:${contentId}`;
      const savedProgressStr = localStorage.getItem(`shiori-manga-progress:${progressKey}`);
      if (savedProgressStr) {
        try {
          const savedProgress = JSON.parse(savedProgressStr);
          if (savedProgress?.chapterId) {
            setResumeChapterId(savedProgress.chapterId);
          }
        } catch (e) {
          console.error('Failed to parse manga progress', e);
        }
      }
    }
  }, [sourceId, contentId]);

  const resumeChapter = useMemo(() => {
    if (!resumeChapterId) return null;
    return unifiedChapters.find(c => c.id === resumeChapterId) || null;
  }, [resumeChapterId, unifiedChapters]);

  const [expandedVolume, setExpandedVolume] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'CHAPTER' | 'VOLUME'>('CHAPTER');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAllRelated, setShowAllRelated] = useState(false);
  const [sortAscending, setSortAscending] = useState(false);
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);
  const [anilistData, setAnilistData] = useState<any>(null);

  useEffect(() => {
    if (title) {
      const fetchAnilist = async () => {
        try {
          const query = `
            query ($search: String) {
              Media(search: $search, type: MANGA) {
                id
                title {
                  english
                  romaji
                  native
                }
                description
                startDate { year }
                staff(perPage: 3) {
                  edges {
                    role
                    node { name { full } }
                  }
                }
                averageScore
                stats {
                  scoreDistribution {
                    score
                    amount
                  }
                }
                source
                format
              }
            }
          `;
          const res = await fetchWithRetry('https://graphql.anilist.co', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, variables: { search: title } })
          });
          const data = await res.json();
          if (data.data?.Media) {
            const media = data.data.Media;
            const totalReviews = media.stats?.scoreDistribution?.reduce((acc: number, cur: any) => acc + cur.amount, 0) || 0;
            const authorNode = media.staff?.edges?.find((e: any) => e.role?.toLowerCase().includes('story') || e.role?.toLowerCase().includes('art')) || media.staff?.edges?.[0];
            const fetchedAuthor = authorNode?.node?.name?.full;
            const fetchedYear = media.startDate?.year;
            setAnilistData({ ...media, totalReviews, fetchedAuthor, fetchedYear });
          }
        } catch (e) {
          console.error("Anilist fetch error:", e);
        }
      };
      fetchAnilist();
    }
  }, [title]);

  const finalDescription = description || anilistData?.description || '';
  const finalAuthor = author && author !== 'Unknown' ? author : anilistData?.fetchedAuthor || 'Unknown';
  const finalYear = year && year !== '?' ? year : anilistData?.fetchedYear || '?';

  const displayDescription = useMemo(() => {
    if (!finalDescription) return '';
    if (isDescriptionExpanded) return finalDescription;
    return finalDescription.length > 250 ? finalDescription.slice(0, 250) + '...' : finalDescription;
  }, [finalDescription, isDescriptionExpanded]);

  const filteredAndSortedChapters = useMemo(() => {
    let list = [...unifiedChapters];

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (ch) =>
          ch.chapter.toLowerCase().includes(q) ||
          ch.title.toLowerCase().includes(q) ||
          ch.volume.toLowerCase().includes(q)
      );
    }

    list.sort((a, b) => {
      const aVol = a.volume === 'None' ? 0 : Number(a.volume) || 0;
      const bVol = b.volume === 'None' ? 0 : Number(b.volume) || 0;
      const aChap = Number(a.chapter) || 0;
      const bChap = Number(b.chapter) || 0;

      if (aVol !== bVol) {
        return sortAscending ? aVol - bVol : bVol - aVol;
      }
      return sortAscending ? aChap - bChap : bChap - aChap;
    });

    return list;
  }, [unifiedChapters, searchQuery, sortAscending]);

  const volumeGroups = useMemo((): VolumeGroup[] => {
    if (activeTab !== 'VOLUME') return [];
    let list = [...unifiedChapters];
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (ch) =>
          ch.chapter.toLowerCase().includes(q) ||
          ch.title.toLowerCase().includes(q) ||
          ch.volume.toLowerCase().includes(q) ||
          `chapter ${ch.chapter}`.toLowerCase().includes(q) ||
          `vol ${ch.volume}`.toLowerCase().includes(q)
      );
    }
    const groups = groupChaptersIntoVolumes(list);
    if (!sortAscending) {
      groups.reverse();
    }
    return groups;
  }, [unifiedChapters, activeTab, searchQuery, sortAscending]);

  const rowVirtualizer = useVirtualizer({
    count: filteredAndSortedChapters.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 57, 
    overscan: 5,
  });

  const ratingScore = anilistData?.averageScore ? (anilistData.averageScore / 10).toFixed(2) : rating ? rating : '?';
  const totalReviews = anilistData?.totalReviews ? anilistData.totalReviews.toLocaleString() : '0';
  const alternateTitles = anilistData?.title ? [anilistData.title.english, anilistData.title.romaji, anilistData.title.native].filter(Boolean).join('; ') : title;
  const formatText = anilistData?.format || 'Manga';

  // Dedicated Android Modern Manga Detail Layout
  if (isAndroid) {
    return (
      <div className="flex flex-col h-full bg-background text-foreground overflow-y-auto overflow-x-hidden relative font-sans no-scrollbar select-none pb-28">
        {/* Backdrop Banner with atmospheric double gradient fade */}
        <div className="relative w-full h-64 sm:h-72 overflow-hidden shrink-0 select-none bg-muted/40">
          {coverUrl && (
            <img
              src={getProxyUrl(sourceId || '', coverUrl)}
              alt=""
              aria-hidden="true"
              className="w-full h-full object-cover object-center filter blur-xl scale-125 opacity-40 brightness-[0.7]"
            />
          )}
          {/* Top vignette for status bar icons */}
          <div className="absolute inset-0 bg-gradient-to-b from-black/70 via-transparent to-transparent pointer-events-none" />
          {/* Bottom fade into background */}
          <div className="absolute inset-0 bg-gradient-to-t from-background via-background/60 to-transparent pointer-events-none" />

          {/* Floating Top Navigation Bar */}
          <div 
            className="absolute top-0 left-0 right-0 z-30 flex items-center justify-between px-4 pt-3"
            style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 12px)' }}
          >
            <button
              type="button"
              onClick={onBack}
              className="w-10 h-10 rounded-full bg-black/40 backdrop-blur-md text-white border border-white/15 flex items-center justify-center active:scale-90 transition-all shadow-md cursor-pointer"
              aria-label="Back to browse"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2">
              {onSaveToLibrary && (
                <button
                  type="button"
                  onClick={onSaveToLibrary}
                  disabled={isInLibrary}
                  className={cn(
                    "w-10 h-10 rounded-full backdrop-blur-md border border-white/15 flex items-center justify-center transition-all shadow-md active:scale-90 cursor-pointer",
                    isInLibrary 
                      ? "bg-emerald-500/25 text-emerald-400 border-emerald-500/40" 
                      : "bg-black/40 text-white"
                  )}
                  aria-label={isInLibrary ? "Bookmarked in library" : "Bookmark manga"}
                >
                  {isInLibrary ? <BookmarkCheck className="w-5 h-5 text-emerald-400" /> : <Bookmark className="w-5 h-5" />}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Header Info Row (Overlapping the Backdrop) */}
        <div className="px-4 -mt-24 relative z-10 flex gap-4 items-end mb-4">
          {/* Floating Poster Thumbnail */}
          <div className="w-28 sm:w-32 aspect-[2/3] rounded-2xl overflow-hidden shadow-2xl border-2 border-background bg-card shrink-0 relative group">
            {coverUrl ? (
              <img
                src={getProxyUrl(sourceId || '', coverUrl)}
                alt={title}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground font-semibold">No Cover</div>
            )}
          </div>

          {/* Right Title & Meta */}
          <div className="flex-1 min-w-0 pb-1 space-y-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/25 text-[10px] font-extrabold uppercase tracking-wider">
                {status || 'RELEASING'}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-secondary border border-border/50 text-foreground/80 text-[10px] font-semibold uppercase">
                {formatText}
              </span>
            </div>

            <h1 className="text-lg sm:text-xl font-black text-foreground leading-snug line-clamp-2 tracking-tight drop-shadow-xs">
              {title}
            </h1>

            <p className="text-xs sm:text-sm font-semibold text-muted-foreground truncate">
              {finalAuthor}
            </p>

            {/* Rating & Stats */}
            <div className="flex items-center gap-2 pt-0.5 text-xs flex-wrap">
              <div className="flex items-center gap-1 font-extrabold text-foreground">
                <Star className="w-4 h-4 text-amber-400 fill-amber-400" />
                <span>{ratingScore}</span>
              </div>
              <span className="text-border">•</span>
              <span className="text-muted-foreground font-semibold">
                {unifiedChapters.length} {unifiedChapters.length === 1 ? 'Chapter' : 'Chapters'}
              </span>
              {finalYear !== '?' && (
                <>
                  <span className="text-border">•</span>
                  <span className="text-muted-foreground font-semibold">{finalYear}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {tools}
        {/* Action Button Bar */}
        <div className="px-4 flex items-center gap-2.5 mb-4">
          <Button disabled={!resumeChapter && !filteredAndSortedChapters.length}
            onClick={() => {
              if (resumeChapter) {
                onReadChapter(resumeChapter);
              } else if (filteredAndSortedChapters.length > 0) {
                onReadChapter(filteredAndSortedChapters[filteredAndSortedChapters.length - 1]);
              }
            }}
            className="flex-1 h-12 rounded-2xl bg-primary hover:bg-primary/90 text-primary-foreground font-extrabold text-sm flex items-center justify-center gap-2 shadow-lg shadow-primary/25 active:scale-98 transition-all cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            <span>{resumeChapter ? `Resume Ch. ${resumeChapter.chapter}` : 'Start Reading'}</span>
          </Button>

          {onSaveToLibrary && (
            <Button
              onClick={onSaveToLibrary}
              variant="outline"
              disabled={isInLibrary}
              className="h-12 px-4 rounded-2xl border-border/70 bg-card hover:bg-card/80 text-xs sm:text-sm font-bold flex items-center gap-2 shadow-xs active:scale-95 shrink-0 cursor-pointer"
            >
              {isInLibrary ? (
                <><BookmarkCheck className="w-4 h-4 text-emerald-400" /> Saved</>
              ) : (
                <><Bookmark className="w-4 h-4 text-foreground/80" /> Save</>
              )}
            </Button>
          )}

          {onDownloadAll && unifiedChapters.length > 0 && (
            <Button
              onClick={onDownloadAll}
              variant="outline"
              className="h-12 px-4 rounded-2xl border-border/70 bg-card hover:bg-card/80 text-xs sm:text-sm font-bold flex items-center gap-2 shadow-xs active:scale-95 shrink-0 cursor-pointer"
            >
              <BookDown className="w-4 h-4 text-primary" />
              <span>Download</span>
            </Button>
          )}
        </div>

        {/* Expandable Synopsis & Genre Chips in a Polished Card */}
        {(displayDescription || (genres && genres.length > 0)) && (
          <div className="px-4 mb-4">
            <div className="p-3.5 rounded-2xl bg-card/60 border border-border/50 shadow-2xs space-y-2.5">
              {displayDescription && (
                <div className="text-xs sm:text-sm text-foreground/85 leading-relaxed font-normal">
                  <span dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(displayDescription.replace(/\n/g, '<br/>')) }} />
                  {finalDescription && finalDescription.length > 180 && (
                    <button
                      type="button"
                      onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                      className="text-primary font-bold ml-1.5 hover:underline cursor-pointer"
                    >
                      {isDescriptionExpanded ? 'Read less' : 'Read more'}
                    </button>
                  )}
                </div>
              )}

              {genres && genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {genres.map(g => (
                    <span key={g} className="px-3 py-1 rounded-full bg-secondary/80 border border-border/40 text-xs font-semibold text-foreground/80">
                      {g}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Chapters Section */}
        <div className="px-4 flex-1">
          {/* Chapter Toolbar */}
          <div className="flex items-center justify-between pb-3 mb-2.5 border-b border-border/40">
            <h2 className="font-black text-sm sm:text-base text-foreground tracking-tight flex items-center">
              Chapters 
              <span className="text-primary font-extrabold text-xs ml-1.5">
                ({filteredAndSortedChapters.length})
              </span>
            </h2>

            <div className="flex items-center gap-2">
              {/* Quick Search with comfortable width */}
              <div className="relative flex items-center">
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter chapters..."
                  className="h-8.5 w-36 sm:w-44 text-xs bg-card border-border/60 rounded-xl pl-8 pr-2.5 shadow-2xs placeholder:text-muted-foreground/60 focus:ring-2 focus:ring-primary/40"
                />
                <Search className="w-3.5 h-3.5 absolute left-2.5 text-muted-foreground pointer-events-none" />
              </div>

              {/* Sort Toggle Button */}
              <button
                type="button"
                onClick={() => setSortAscending(!sortAscending)}
                className="h-8.5 px-3 rounded-xl bg-card border border-border/60 text-xs font-bold flex items-center gap-1.5 text-foreground/80 hover:text-foreground active:scale-95 transition-all shadow-2xs cursor-pointer"
                title="Sort chapters"
              >
                <ArrowUpDown className="w-3.5 h-3.5 text-primary" />
                <span>{sortAscending ? 'Oldest' : 'Newest'}</span>
              </button>
            </div>
          </div>

          {/* Chapters List */}
          {chaptersLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-muted-foreground text-xs">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
              <span>Loading chapters...</span>
            </div>
          ) : chaptersError ? (
            <div className="p-4 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs flex flex-col gap-3">
              <span>{chaptersError}</span>
              {(onVerifyCf || onRetryChapters) && (
                <div className="flex items-center gap-2">
                  {onVerifyCf && (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={onVerifyCf}
                      disabled={cfVerifying}
                    >
                      {cfVerifying ? "Verifying..." : "Verify in Browser"}
                    </Button>
                  )}
                  {onRetryChapters && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={onRetryChapters}
                      disabled={cfVerifying}
                    >
                      Retry
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : filteredAndSortedChapters.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground text-xs">
              No chapters found
            </div>
          ) : (
            <div className="space-y-2">
              {filteredAndSortedChapters.map((chapter) => {
                const isLastRead = chapter.id === lastReadChapterId;
                const isResume = chapter.id === resumeChapterId;
                const dlStatus = chapterDownloadStatus?.[chapter.id];
                const displayLabel = chapterDisplayLabel(chapter);

                // Deduplicate subtitle: Only show if it's NOT identical to the label, chapter number, or generic chapter string
                const rawTitle = (chapter.title || '').trim();
                const isDuplicateTitle = !rawTitle || 
                  rawTitle.toLowerCase() === displayLabel.toLowerCase() ||
                  rawTitle.toLowerCase() === `chapter ${chapter.chapter}`.toLowerCase() ||
                  rawTitle.toLowerCase() === `ch. ${chapter.chapter}`.toLowerCase() ||
                  rawTitle.toLowerCase() === `ch ${chapter.chapter}`.toLowerCase() ||
                  rawTitle.toLowerCase() === chapter.chapter.toLowerCase();
                const distinctTitle = isDuplicateTitle ? null : rawTitle;

                return (
                  <div
                    key={chapter.id}
                    onClick={() => onReadChapter(chapter)}
                    className={cn(
                      "p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 active:scale-[0.99]",
                      isResume
                        ? "bg-primary/10 border-primary/30 shadow-xs"
                        : isLastRead
                        ? "bg-card/40 border-border/40 opacity-75"
                        : "bg-card/80 hover:bg-card border-border/60 shadow-2xs"
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      {/* Top row: Chapter label + Status Badge */}
                      <div className="flex items-center gap-2">
                        <span className={cn(
                          "font-extrabold text-sm truncate tracking-tight",
                          isResume ? "text-primary" : "text-foreground"
                        )}>
                          {displayLabel}
                        </span>
                        {isResume && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-primary text-primary-foreground shadow-xs">
                            Current
                          </span>
                        )}
                        {isLastRead && !isResume && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-muted text-muted-foreground border border-border/50">
                            Read
                          </span>
                        )}
                      </div>

                      {/* Distinct Subtitle (ONLY if it's not a duplicate of Chapter X) */}
                      {distinctTitle && (
                        <p className="text-xs font-medium text-foreground/80 truncate mt-1">
                          {distinctTitle}
                        </p>
                      )}

                      {/* Bottom Meta Row: Date & Scanlation Group */}
                      {(chapter.date || chapter.scanlationGroup || ((chapter.pages ?? 0) > 0)) && (
                        <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground/75 mt-1">
                          {chapter.date && chapter.date !== 'Unknown' && <span>{chapter.date}</span>}
                          {chapter.scanlationGroup && (
                            <>
                              {chapter.date && chapter.date !== 'Unknown' && <span>•</span>}
                              <span className="truncate">{chapter.scanlationGroup}</span>
                            </>
                          )}
                          {(chapter.pages ?? 0) > 0 && (
                            <>
                              <span>•</span>
                              <span>{chapter.pages}p</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right Download Button */}
                    {onDownloadChapter && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadChapter(chapter);
                        }}
                        disabled={dlStatus === 'downloading' || dlStatus === 'queued'}
                        aria-label={`${dlStatus === 'done' ? 'Open' : 'Download'} ${displayLabel}`}
                        className="w-[44px] h-[44px] rounded-xl flex items-center justify-center bg-secondary/70 hover:bg-secondary text-muted-foreground hover:text-foreground active:scale-90 transition-transform shrink-0 border border-border/40 cursor-pointer"
                      >
                        {dlStatus === 'done' ? <BookOpen className="h-4 w-4 text-primary" /> : <ChapterDownloadStatusIcon status={dlStatus} />}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-background text-foreground overflow-y-auto overflow-x-hidden relative font-sans">
      {/* Background Gradient / Blur */}
      <div
        className="absolute top-0 left-0 right-0 h-[65vh] opacity-30 pointer-events-none transition-all duration-1000"
        style={{
          backgroundImage: `url(${getProxyUrl(sourceId || '', coverUrl || '') || ''})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          filter: 'blur(60px) saturate(2)',
          WebkitMaskImage: 'linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0) 100%)',
          maskImage: 'linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0) 100%)',
        }}
      />
      <div className="absolute top-0 left-0 right-0 h-[65vh] bg-gradient-to-b from-background/20 via-background/60 to-background pointer-events-none" />

      {/* Main Content Area */}
      <div className="relative z-10 p-3.5 sm:p-6 md:p-10 max-w-[1400px] mx-auto w-full pt-[calc(env(safe-area-inset-top,0px)+0.375rem)] md:pt-10 pb-32 md:pb-16">
        {/* Top Action Bar */}
        <div className="flex items-center justify-between mb-4 sm:mb-6">
          {/* Back Button */}
          <button
            onClick={onBack}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-secondary/80 hover:bg-secondary text-foreground transition-all font-semibold text-xs sm:text-sm active:scale-95 border border-border/40 shadow-xs cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" /> <span>Back to browse</span>
          </button>
        </div>

        {/* Hero Section */}
        <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] lg:grid-cols-[260px_1fr] gap-6 md:gap-10 mb-8 md:mb-12">
          
          {/* Left Column (Cover) */}
          <div className="w-full shrink-0 flex flex-col items-center md:items-start relative z-20">
            <div className="w-[180px] sm:w-[220px] md:w-full aspect-[2/3] rounded-xl overflow-hidden shadow-[0_20px_40px_-15px_rgba(0,0,0,0.5)] border border-border/50 bg-card/50 backdrop-blur-sm relative group">
            {coverUrl ? (
              <>
                <img src={getProxyUrl(sourceId || '', coverUrl)} alt={title} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105" loading="lazy" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
              </>
            ) : (
              <div className="w-full h-full flex items-center justify-center text-muted-foreground/80 font-medium">No Cover</div>
            )}
            </div>
          </div>

          {/* Right/Middle Column (Title, Description, Details) */}
          <div className="flex flex-col min-w-0 pt-1 md:pt-4 relative z-20">
            <div className="flex items-center gap-2 sm:gap-3 mb-2 sm:mb-3">
              <span className="px-2.5 py-0.5 sm:px-3 sm:py-1 bg-primary/10 text-primary border border-primary/20 rounded-full text-[11px] sm:text-xs font-bold tracking-widest uppercase">
                {status || 'RELEASING'}
              </span>
              <span className="px-2.5 py-0.5 sm:px-3 sm:py-1 bg-secondary border border-border/50 text-foreground/80 rounded-full text-[11px] sm:text-xs font-medium">
                {formatText}
              </span>
            </div>
            
            <h1 className="text-2xl sm:text-4xl md:text-5xl font-bold text-foreground mb-2 sm:mb-3 leading-tight tracking-tight drop-shadow-md">
              {title}
            </h1>
            
            {alternateTitles && (
              <AppTooltip content={alternateTitles}>
                <p className="text-xs sm:text-sm md:text-base text-muted-foreground/80 mb-4 sm:mb-6 line-clamp-2 max-w-3xl">
                  {alternateTitles}
                </p>
              </AppTooltip>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 sm:gap-3 mb-4 sm:mb-6">
              <div className="w-full sm:w-auto">
                <Button disabled={!resumeChapter && !filteredAndSortedChapters.length} onClick={() => {
                  if (resumeChapter) {
                    onReadChapter(resumeChapter);
                  } else if (filteredAndSortedChapters.length > 0) {
                    onReadChapter(filteredAndSortedChapters[filteredAndSortedChapters.length - 1]);
                  }
                }}
                        className="w-full sm:w-auto gap-2.5 px-6 sm:px-8 h-12 rounded-xl sm:rounded-full text-sm font-bold bg-primary hover:bg-primary/90 text-primary-foreground shadow-lg shadow-primary/20 transition-all hover:-translate-y-0.5">
                  {resumeChapter ? 'RESUME' : 'READ'} <Play className="w-4.5 h-4.5 sm:w-4 sm:h-4 fill-current ml-0.5" />
                </Button>
              </div>
              <div className="grid grid-cols-2 sm:flex gap-2.5 w-full sm:w-auto">
                {onSaveToLibrary && (
                  <Button
                    onClick={onSaveToLibrary}
                    variant="outline"
                    disabled={isInLibrary}
                    className="gap-2 px-4 sm:px-6 h-12 rounded-xl sm:rounded-full text-xs sm:text-sm font-semibold border-border/50 bg-secondary hover:bg-secondary/60 backdrop-blur-sm transition-all"
                  >
                    {isInLibrary
                      ? <><BookmarkCheck className="w-4.5 h-4.5 sm:w-4 sm:h-4 text-green-400 shrink-0" /> SAVED</>
                      : <><Bookmark className="w-4.5 h-4.5 sm:w-4 sm:h-4 text-foreground/80 shrink-0" /> SAVE</>}
                  </Button>
                )}
                {onDownloadAll && unifiedChapters.length > 0 && (
                  <Button
                    onClick={onDownloadAll}
                    variant="outline"
                    className="gap-2 px-4 sm:px-6 h-12 rounded-xl sm:rounded-full text-xs sm:text-sm font-semibold border-border/50 bg-secondary hover:bg-secondary/60 backdrop-blur-sm transition-all"
                  >
                    <BookDown className="w-4.5 h-4.5 sm:w-4 sm:h-4 text-primary shrink-0" /> <span className="sm:hidden">DOWNLOAD</span><span className="hidden sm:inline">Download Manga</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Stats Row */}
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-y-3 gap-x-4 sm:gap-6 mb-6 p-3 sm:p-4 rounded-xl sm:rounded-2xl bg-secondary border border-border/30 backdrop-blur-md">
              <div className="flex flex-col">
                <span className="text-[10px] sm:text-xs text-muted-foreground uppercase tracking-wider mb-0.5 font-semibold">Rating</span>
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <Star className="w-3 h-3 sm:w-4 sm:h-4 text-yellow-400 fill-yellow-400" />
                  <span className="font-bold text-foreground text-sm sm:text-lg leading-none">{ratingScore}</span>
                  <span className="text-[10px] sm:text-xs text-muted-foreground hidden sm:inline-block ml-1">({totalReviews} revs)</span>
                </div>
              </div>
              <div className="w-px h-8 bg-secondary/50 hidden sm:block"></div>
              <div className="flex flex-col">
                <span className="text-[10px] sm:text-xs text-muted-foreground uppercase tracking-wider mb-0.5 font-semibold">Chapters</span>
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <FileText className="w-3 h-3 sm:w-4 sm:h-4 text-blue-400" />
                  <span className="font-bold text-foreground text-sm sm:text-lg leading-none">{filteredAndSortedChapters.length}</span>
                </div>
              </div>
              <div className="w-px h-8 bg-secondary/50 hidden sm:block"></div>
              <div className="flex flex-col">
                <span className="text-[10px] sm:text-xs text-muted-foreground uppercase tracking-wider mb-0.5 font-semibold">Author</span>
                <AppTooltip content={finalAuthor}>
                  <span className="font-medium text-foreground text-xs sm:text-sm max-w-[120px] sm:max-w-[150px] truncate">{finalAuthor}</span>
                </AppTooltip>
              </div>
              <div className="w-px h-8 bg-secondary/50 hidden sm:block"></div>
              <div className="flex flex-col">
                <span className="text-[10px] sm:text-xs text-muted-foreground uppercase tracking-wider mb-0.5 font-semibold">Published</span>
                <span className="font-medium text-foreground text-xs sm:text-sm">{finalYear}</span>
              </div>
            </div>

            {(displayDescription || (genres && genres.length > 0)) && (
              <div className="text-sm md:text-base text-foreground/80 leading-relaxed max-w-4xl bg-white/[0.02] border border-border/30 rounded-xl p-5 backdrop-blur-sm">
                {displayDescription && (
                  <span dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(displayDescription.replace(/\n/g, '<br/>')) }} />
                )}
                {finalDescription && finalDescription.length > 250 && (
                  <button
                    onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                    className="text-primary hover:text-primary/80 hover:underline ml-2 font-semibold focus:outline-none transition-colors"
                  >
                    {isDescriptionExpanded ? 'Read less' : 'Read more'}
                  </button>
                )}
                
                {/* Genres Inline */}
                {genres && genres.length > 0 && (
                  <div className={cn("flex flex-wrap gap-2", displayDescription && "mt-6 pt-4 border-t border-border/30")}>
                    {genres.map(g => (
                      <span key={g} className="px-3 py-1 bg-secondary border border-border/50 rounded-md text-xs font-medium text-foreground/70">
                        {g}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Chapters & Related Layout */}
        <div className="flex flex-col lg:flex-row gap-8 relative z-20 mt-4">
          
          {/* Main Left Area: Chapters */}
          <div className="flex-1 min-w-0">
            {/* Tabs & Search Row */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-border/50">
              <div className="flex gap-6">
                <button
                  className={`pb-2 text-sm font-bold tracking-widest uppercase transition-all relative ${activeTab === 'CHAPTER' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
                  onClick={() => setActiveTab('CHAPTER')}
                >
                  Chapters
                  {activeTab === 'CHAPTER' && <div className="absolute bottom-[-17px] left-0 right-0 h-[2px] bg-primary rounded-t-full shadow-[0_0_8px_rgba(var(--primary),0.8)]" />}
                </button>
                <button
                  className={`pb-2 text-sm font-bold tracking-widest uppercase transition-all relative ${activeTab === 'VOLUME' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
                  onClick={() => setActiveTab('VOLUME')}
                >
                  Volumes
                  {activeTab === 'VOLUME' && <div className="absolute bottom-[-17px] left-0 right-0 h-[2px] bg-primary rounded-t-full shadow-[0_0_8px_rgba(var(--primary),0.8)]" />}
                </button>
              </div>

              <div className="flex items-center gap-3">
                <div className="px-3 py-1.5 rounded-full bg-secondary border border-border/50 text-xs font-medium text-foreground/80 flex items-center gap-2 backdrop-blur-sm">
                  <Globe className="w-3.5 h-3.5" /> EN
                </div>
                
                <div className="relative w-full sm:w-48 group">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground group-focus-within:text-primary transition-colors" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chap..."
                    className="h-9 pl-9 bg-secondary hover:bg-secondary/50 border-border/50 text-foreground text-sm focus-visible:ring-1 focus-visible:ring-primary rounded-full transition-all"
                  />
                </div>
              </div>
            </div>

            {tools}
            {/* Chapter Container */}
            <div className="bento-widget rounded-2xl overflow-hidden border border-border/50 bg-card/40 backdrop-blur-md shadow-xl">
              <div 
                ref={parentRef}
                className="flex flex-col max-h-[600px] overflow-y-auto custom-scrollbar relative"
              >
                {chaptersLoading ? (
                  <div className="p-8 text-center text-muted-foreground/80 flex flex-col items-center justify-center gap-2">
                    {sourceId === 'mangafire' && (
                      <span className="text-[10px] font-bold uppercase tracking-wider bg-primary/10 text-primary border border-primary/20 px-2.5 py-0.5 rounded-full">
                        Cloudflare Active
                      </span>
                    )}
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Loader2 className="w-4 h-4 animate-spin text-primary" />
                      <span>{sourceId === 'mangafire' ? 'Bypassing Cloudflare to load chapters...' : 'Loading chapters...'}</span>
                    </div>
                  </div>
                ) : chaptersError ? (
                  <div className="p-8 text-center flex flex-col items-center justify-center gap-3">
                    <div className="text-sm text-red-400 max-w-md">{chaptersError}</div>
                    {(onVerifyCf || onRetryChapters) && (
                      <div className="flex items-center gap-2">
                        {onVerifyCf && (
                          <Button
                            size="sm"
                            variant="default"
                            onClick={onVerifyCf}
                            disabled={cfVerifying}
                          >
                            {cfVerifying ? "Verifying..." : "Verify in Browser"}
                          </Button>
                        )}
                        {onRetryChapters && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={onRetryChapters}
                            disabled={cfVerifying}
                          >
                            Retry
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ) : filteredAndSortedChapters.length === 0 ? (
                  <div className="p-8 text-center text-muted-foreground/80">No chapters found</div>
                ) : activeTab === 'CHAPTER' ? (
                  <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
                    {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                      const idx = virtualRow.index;
                      const ch = filteredAndSortedChapters[idx];
                      const fullTitle = formatChapterTitle(ch);
                      
                      const isHighlighted = lastReadChapterId ? ch.id === lastReadChapterId : idx === 0;
                      const chStatus = chapterDownloadStatus?.[ch.id];

                      return (
                        <div 
                          key={ch.id} 
                          onClick={() => onReadChapter(ch)}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: `${virtualRow.size}px`,
                            transform: `translateY(${virtualRow.start}px)`,
                          }}
                          className={`flex items-center justify-between px-3 sm:px-4 py-3 cursor-pointer transition-colors border-b border-border/30 hover:bg-secondary ${isHighlighted ? 'bg-primary/10 border-l-2 border-l-primary' : 'border-l-2 border-l-transparent'}`}
                        >
                          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 pr-2">
                            {isHighlighted && <Play className="w-3.5 h-3.5 text-primary fill-primary shrink-0 drop-shadow-sm" />}
                            <span className={`truncate text-xs sm:text-sm ${isHighlighted ? 'text-primary font-bold' : 'text-foreground/90 font-medium'}`}>
                              {fullTitle || 'Chapter'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                            <div className="flex flex-col items-end">
                              {ch.scanlationGroup && (
                                <AppTooltip content={ch.scanlationGroup} side="top">
                                  <span className="text-[11px] font-medium text-foreground/60 max-w-[100px] sm:max-w-[150px] truncate">
                                    {ch.scanlationGroup}
                                  </span>
                                </AppTooltip>
                              )}
                              {ch.date && ch.date !== 'Unknown' && (
                                <span className="text-[11px] text-muted-foreground/70">
                                  {ch.date}
                                </span>
                              )}
                            </div>
                            {onDownloadChapter && (
                              <AppTooltip content={chStatus === 'done' ? 'Open in reader' : 'Download this chapter'} side="left">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onDownloadChapter(ch);
                                  }}
                                  disabled={chStatus === 'downloading' || chStatus === 'queued'}
                                  aria-label={`${chStatus === 'done' ? 'Open' : 'Download'} ${chapterDisplayLabel(ch)}`}
                                  data-status={chStatus ?? 'idle'}
                                  className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors hover:bg-primary/15 hover:text-primary disabled:opacity-60 disabled:pointer-events-none"
                                >
                                  {chStatus === 'done' ? <BookOpen className="h-4 w-4 text-primary" /> : <ChapterDownloadStatusIcon status={chStatus} />}
                                </button>
                              </AppTooltip>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  volumeGroups.length === 0 ? (
                    <div className="p-8 text-center text-muted-foreground/80">No volumes found</div>
                  ) : (
                    volumeGroups.map((vol) => {
                      const isExpanded = expandedVolume === vol.id;
                      const volDownloadStatus = getVolumeDownloadStatus(vol.chapters, chapterDownloadStatus);

                      return (
                        <div key={vol.id} className="border-b border-border/30 last:border-b-0 transition-colors">
                          <div 
                            className={cn(
                              "flex items-center justify-between p-4 cursor-pointer hover:bg-secondary/60 transition-all select-none group",
                              isExpanded && "bg-secondary/40 border-l-2 border-l-primary"
                            )}
                            onClick={() => setExpandedVolume(isExpanded ? null : vol.id)}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 group-hover:bg-primary/20 transition-colors">
                                {vol.volumeNumber ?? '#'}
                              </div>
                              <div className="flex flex-col min-w-0">
                                <span className="font-bold text-sm sm:text-base text-foreground group-hover:text-primary transition-colors truncate">
                                  {vol.volumeLabel}
                                </span>
                                <span className="text-xs text-muted-foreground font-medium">
                                  {vol.chapterRangeLabel} · {vol.chapters.length} {vol.chapters.length === 1 ? 'chapter' : 'chapters'}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 ml-3" onClick={(e) => e.stopPropagation()}>
                              {/* Download Volume Button */}
                              {volDownloadStatus.isAllDone ? (
                                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full text-xs font-bold shadow-xs">
                                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                                  <span className="hidden sm:inline">Downloaded</span>
                                </div>
                              ) : volDownloadStatus.isDownloading ? (
                                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-primary/10 border border-primary/20 text-primary rounded-full text-xs font-bold shadow-xs">
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  <span>{volDownloadStatus.doneCount}/{volDownloadStatus.totalCount}</span>
                                </div>
                              ) : (
                                (onDownloadChapters || onDownloadChapter) && (
                                  <AppTooltip content={`Download ${vol.volumeLabel} (${vol.chapters.length} chapters)`} side="top">
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => {
                                        const toDownload = vol.chapters.filter(c => chapterDownloadStatus?.[c.id] !== 'done');
                                        if (onDownloadChapters) {
                                          onDownloadChapters(toDownload);
                                        } else if (onDownloadChapter) {
                                          toDownload.forEach(ch => onDownloadChapter(ch));
                                        }
                                      }}
                                      aria-label={`Download ${vol.volumeLabel} (${vol.chapters.length} chapters)`}
                                      className="h-8 px-3 rounded-full text-xs font-bold gap-1.5 bg-secondary/80 hover:bg-primary hover:text-primary-foreground border-border/50 transition-all shadow-xs"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      <span className="hidden sm:inline">Download Vol</span>
                                    </Button>
                                  </AppTooltip>
                                )
                              )}

                              {/* Expand/Collapse Chevron Button */}
                              <AppTooltip content={isExpanded ? "Collapse" : "Expand"} side="top">
                                <button 
                                  type="button"
                                  onClick={() => setExpandedVolume(isExpanded ? null : vol.id)}
                                  aria-label={isExpanded ? "Collapse" : "Expand"}
                                  className="p-1.5 rounded-full hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                                >
                                  <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", isExpanded && "rotate-180")} />
                                </button>
                              </AppTooltip>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="bg-secondary/15 divide-y divide-border/20 border-t border-border/20">
                              {vol.chapters.map((ch) => {
                                const fullTitle = formatChapterTitle(ch);
                                const isHighlighted = lastReadChapterId ? ch.id === lastReadChapterId : false;
                                const chStatus = chapterDownloadStatus?.[ch.id];
                                return (
                                  <div 
                                    key={ch.id} 
                                    onClick={() => onReadChapter(ch)}
                                    className={cn(
                                      "flex items-center justify-between p-3 pl-8 sm:pl-10 cursor-pointer transition-colors hover:bg-secondary/60",
                                      isHighlighted ? "bg-primary/10 border-l-2 border-l-primary" : "border-l-2 border-l-transparent"
                                    )}
                                  >
                                    <div className="flex items-center gap-3 min-w-0">
                                      {isHighlighted && <Play className="w-3 h-3 text-primary fill-primary shrink-0" />}
                                      <span className={cn("truncate text-sm", isHighlighted ? "text-primary font-bold" : "text-foreground/80 font-medium")}>
                                        {fullTitle}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0 ml-4">
                                      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                                        <div className="flex flex-col items-end">
                                          {ch.scanlationGroup && (
                                            <AppTooltip content={ch.scanlationGroup}>
                                              <span className="text-[11px] font-medium text-foreground/60 max-w-[100px] sm:max-w-[150px] truncate">
                                                {ch.scanlationGroup}
                                              </span>
                                            </AppTooltip>
                                          )}
                                          {ch.date && ch.date !== 'Unknown' && (
                                            <span className="text-[11px] text-muted-foreground/70">
                                              {ch.date}
                                            </span>
                                          )}
                                        </div>
                                        {onDownloadChapter && (
                                          <AppTooltip content={chStatus === 'done' ? 'Open in reader' : 'Download this chapter'}>
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                onDownloadChapter(ch);
                                              }}
                                              disabled={chStatus === 'downloading' || chStatus === 'queued'}
                                              aria-label={`${chStatus === 'done' ? 'Open' : 'Download'} ${chapterDisplayLabel(ch)}`}
                                              data-status={chStatus ?? 'idle'}
                                              className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors hover:bg-primary/15 hover:text-primary disabled:opacity-60 disabled:pointer-events-none"
                                            >
                                              {chStatus === 'done' ? <BookOpen className="h-4 w-4 text-primary" /> : <ChapterDownloadStatusIcon status={chStatus} />}
                                            </button>
                                          </AppTooltip>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )
                )}
              </div>
            </div>
          </div>

          {/* Right Sidebar: Related */}
          <div className="w-full lg:w-72 flex flex-col gap-6">
            
            {/* Related Manga */}
            {relatedManga && relatedManga.length > 0 && (
              <div className="bento-widget rounded-2xl overflow-hidden border border-border/50 bg-card/40 backdrop-blur-md shadow-xl">
                <div className="px-5 py-4 flex items-center justify-between border-b border-border/50 bg-secondary/20">
                  <h3 className="font-bold text-sm text-foreground tracking-wide uppercase">Related Manga</h3>
                  {relatedManga.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setShowAllRelated((prev) => !prev)}
                      className="text-xs text-primary font-medium hover:text-primary/80 transition-colors cursor-pointer"
                    >
                      {showAllRelated ? 'Less' : 'More'}
                    </button>
                  )}
                </div>
                <div className="p-3 flex flex-col">
                  {(showAllRelated ? relatedManga : relatedManga.slice(0, 5)).map((m, i) => (
                    <div key={i} className="px-3 py-2.5 text-sm font-medium text-foreground/80 hover:text-foreground hover:bg-secondary cursor-pointer rounded-lg transition-colors truncate"
                         onClick={() => onMangaClick && onMangaClick(m.id)}>
                      {m.title}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* You may also like */}
            {recommendedManga && recommendedManga.length > 0 && (
              <div className="bento-widget rounded-2xl overflow-hidden border border-border/50 bg-card/40 backdrop-blur-md shadow-xl">
                <div className="px-5 py-4 border-b border-border/50 bg-secondary/20">
                  <h3 className="font-bold text-sm text-foreground tracking-wide uppercase">You may also like</h3>
                </div>
                <div className="p-4 flex flex-col gap-4">
                  {recommendedManga.slice(0, 4).map((m, i) => (
                    <div key={i} className="flex gap-4 cursor-pointer group" onClick={() => onMangaClick && onMangaClick(m.id)}>
                      <div className="w-14 h-20 bg-secondary/40 rounded-md shrink-0 overflow-hidden shadow-md">
                        {m.coverUrl && <img src={getProxyUrl(sourceId || '', m.coverUrl)} className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" alt="" />}
                      </div>
                      <div className="flex flex-col justify-center min-w-0 py-1">
                        <div className="text-sm font-bold text-foreground/90 truncate group-hover:text-primary transition-colors mb-1">{m.title}</div>
                        <div className="text-xs font-medium text-muted-foreground bg-secondary w-fit px-2 py-0.5 rounded-md">Chap {m.latestChapter || '?'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
