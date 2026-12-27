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
}: FeaturedContinueCardProps) {
  // If series is passed, identify the active/next book to continue
  const nextBook = series ? (series.books.find(b => b.reading_status !== 'completed') || series.books[0]) : propBook;
  const book = nextBook || propBook;
  
  const percent = progress.progressPercent || 0;
  const clampedProgress = Math.min(Math.max(percent, 0), 100);
  const coverPath = book?.cover_path || series?.firstCover;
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
    <article className="bento-widget home-resume group">
      {coverUrl && <img className="home-resume-art" src={coverUrl} alt="" aria-hidden="true" decoding="async" />}
      <div className="home-resume-cover">
        {coverUrl ? <img src={coverUrl} alt="" decoding="async" /> : <BookOpen size={32} />}
      </div>
      <div className="home-resume-copy">
        <div className="flex items-center flex-wrap gap-2 text-primary">
          <span className="text-[11px] uppercase tracking-widest font-bold">
            {series ? 'Continue Series' : 'Continue Reading'}
          </span>
          {series && <span className="flex items-center gap-1 text-xs"><Layers size={14} /> {series.bookCount} vols</span>}
        </div>
        <h2 className="home-resume-title line-clamp-2" title={title}>{title}</h2>
        <p className="text-sm text-muted-foreground line-clamp-1">{authorText}</p>
      </div>
      <div className="home-resume-actions">
        <div className="flex items-center gap-3">
          <div role="progressbar" aria-label="Reading progress" aria-valuenow={Math.round(clampedProgress)} className="flex-1 h-1.5 rounded-full bg-foreground/10 overflow-hidden">
            <div className="h-full bg-primary rounded-full motion-safe:transition-[width] duration-500"
              style={{ width: clampedProgress + '%' }} />
          </div>
          <span className="text-xs font-semibold tabular-nums">{Math.round(clampedProgress)}%</span>
        </div>
        <button type="button" aria-label={'Resume ' + title} onClick={handleClick}
          className="inline-flex items-center justify-center px-5 gap-2 min-h-11 rounded-full bg-primary text-primary-foreground group-hover:bg-primary/90 text-sm font-semibold">
          <PlayCircle size={18} /> Resume
        </button>
      </div>
    </article>
  );
}
