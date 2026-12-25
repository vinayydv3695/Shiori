import React from 'react';
import { PlayCircle, BookOpen, Layers } from 'lucide-react';
import type { Book, ReadingProgress } from '@/lib/tauri';
import type { SeriesGroup } from '@/hooks/useGroupedLibrary';
import { useCoverImage } from '../common/hooks/useCoverImage';

interface FeaturedContinueCardProps {
  book?: Book;
  series?: SeriesGroup;
  progress: ReadingProgress;
  onOpenBook: (book: Book) => void;
  onViewSeries?: (series: SeriesGroup) => void;
  isManga: boolean;
}

export function FeaturedContinueCard({
  book: propBook,
  series,
  progress,
  onOpenBook,
  onViewSeries,
  isManga
}: FeaturedContinueCardProps) {
  // If series is passed, identify the active/next book to continue
  const nextBook = series ? (series.books.find(b => b.reading_status !== 'completed') || series.books[0]) : propBook;
  const book = nextBook || propBook;
  
  const percent = progress.progressPercent || 0;
  const clampedProgress = Math.min(Math.max(percent, 0), 100);
  const coverPath = series?.firstCover || book?.cover_path;
  const { coverUrl } = useCoverImage(book?.id, coverPath);

  if (!book && !series) return null;

  const title = series?.title || book?.title || '';
  const authorText = series 
    ? Array.from(series.authors).join(', ') || 'Unknown Author'
    : book?.authors?.map(a => a.name).join(', ') || 'Unknown Author';

  const handleClick = () => {
    if (book) {
      onOpenBook(book);
    }
  };

  return (
    <div className="flex flex-col justify-center h-full min-h-[280px] rounded-xl bg-card border cursor-pointer group hover:border-primary/40"
      onClick={handleClick}>
      {/* Content */}
      <div className="relative z-10 p-6 flex flex-col gap-4">
        <div className="flex items-start gap-5">
          {/* Cover Thumbnail */}
          <div className="w-28 aspect-[2/3] shrink-0 rounded-md overflow-hidden shadow-sm bg-muted">
            {coverUrl ? (
              <img src={coverUrl} alt={title} decoding="async" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full bg-muted flex items-center justify-center">
                <BookOpen size={24} className="text-muted-foreground/50" />
              </div>
            )}
          </div>
          
          <div className="flex flex-col gap-1.5 pt-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-widest font-black text-primary">
                {series ? 'Continue Series' : 'Continue Reading'}
              </span>
              {series && (
                <span className="text-[10px] text-foreground/80 font-bold flex items-center gap-1 bg-secondary/80 px-2 py-0.5 rounded-full border border-border/30">
                  <Layers className="w-3 h-3 text-primary" />
                  {series.bookCount} Vols
                </span>
              )}
            </div>
            <h2 className="text-2xl font-semibold leading-tight line-clamp-2 text-foreground">
              {title}
            </h2>
            <p className="text-sm text-muted-foreground line-clamp-1">
              {authorText}
            </p>
          </div>
        </div>

        {/* Progress & Action */}
        <div className="flex items-center gap-4 mt-2">
          <div className="flex-1 h-2 rounded-full bg-foreground/10 overflow-hidden relative">
            <div 
              className="absolute top-0 left-0 h-full bg-primary rounded-full transition-all duration-500 ease-out"
              style={{ width: `${clampedProgress}%` }}
            />
          </div>
          <span className="text-xs font-semibold text-foreground/80 min-w-[3ch]">
            {Math.round(clampedProgress)}%
          </span>
          <button 
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleClick(); }}
            className="flex items-center justify-center px-4 gap-2 min-h-11 rounded-lg bg-primary text-primary-foreground group-hover:bg-primary/90 text-sm font-semibold">
            <PlayCircle size={18} /> Resume
          </button>
        </div>
      </div>
    </div>
  );
}
