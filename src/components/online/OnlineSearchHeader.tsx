import { ArrowRight, BookOpen, Library, Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useUIStore } from '@/store/uiStore';
import type { SourceKind } from '@/store/sourceStore';
import { useIsMobile } from '@/hooks/useIsMobile';
import { OnlineSourceSelector, type BookScope } from './OnlineSourceSelector';
import { DownloadsButton } from './DownloadQueuePanel';

interface OnlineSearchHeaderProps {
  kind: SourceKind;
  bookScope?: BookScope;
  searchValue: string;
  loading: boolean;
  disabled?: boolean;
  disabledMessage?: string;
  onSearchValueChange: (value: string) => void;
  onSubmit: () => void;
  onFilters: () => void;
  hasFilters: boolean;
}

export function OnlineSearchHeader({
  kind, bookScope, searchValue, loading, disabled, disabledMessage,
  onSearchValueChange, onSubmit, onFilters, hasFilters,
}: OnlineSearchHeaderProps) {
  const both = usePreferencesStore(s => s.preferences?.preferredContentType === 'both');
  const setView = useUIStore(s => s.setCurrentView);
  const mobile = useIsMobile();
  const canSubmit = !disabled && !loading && (searchValue.trim() || (kind === 'books' && hasFilters));
  const label = kind === 'books' ? 'Books' : 'Manga';
  const downloads = <DownloadsButton iconOnly={mobile} className={mobile ? 'size-[44px] rounded-full bg-card text-foreground [&>svg]:size-[18px]' : undefined} />;

  return (
    <header className="shrink-0 border-b border-border/50 bg-background px-4 pt-3 md:px-6">
      <div className={cn('mx-auto max-w-7xl', !mobile && 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pb-3')}>
        {mobile && (
          <div className="mb-3 flex items-center justify-between gap-3">
            {both ? (
              <nav aria-label="Browse" className="flex flex-1 max-w-[340px] rounded-full border border-border/60 bg-card p-1 shadow-2xs">
                {(['books', 'manga'] as const).map(type => {
                  const Icon = type === 'books' ? Library : BookOpen;
                  return (
                    <button key={type} type="button" aria-pressed={type === kind}
                      onClick={() => setView(type === 'books' ? 'online-books' : 'online-manga')}
                      className="flex h-[36px] flex-1 items-center justify-center gap-1.5 rounded-full text-sm font-semibold text-muted-foreground transition-colors aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:shadow-sm">
                      <Icon size={16} />{type === 'books' ? 'Books' : 'Manga'}
                    </button>
                  );
                })}
              </nav>
            ) : <h1 className="text-xl font-semibold tracking-tight">Online {label}</h1>}
            {downloads}
          </div>
        )}
        <form role="search" className="flex min-w-0 flex-[1_1_300px] items-center rounded-2xl max-lg:basis-full border border-border/60 bg-card pl-4 pr-1 shadow-2xs focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/10"
          onSubmit={event => { event.preventDefault(); if (canSubmit) onSubmit(); }}>
          <Search size={18} className="shrink-0 text-muted-foreground" />
          <input aria-label={`Search ${kind}`} enterKeyHint="search" disabled={disabled} value={searchValue}
            onChange={event => onSearchValueChange(event.target.value)}
            placeholder={`Search ${kind} or authors…`}
            className="h-[46px] min-w-0 flex-1 border-none bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground" />
          {searchValue && <button type="button" aria-label="Clear search" onClick={() => onSearchValueChange('')}
            className="grid size-[40px] place-items-center text-muted-foreground"><X size={17} /></button>}
          {(!mobile || searchValue.trim() || loading) && (
            <button type="submit" disabled={!canSubmit} aria-label="Search"
              className={cn('grid h-[38px] shrink-0 place-items-center rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:bg-secondary disabled:text-muted-foreground', mobile ? 'w-[38px]' : 'px-5')}>
              {loading ? <Loader2 size={18} className="animate-spin" /> : mobile ? <ArrowRight size={18} /> : 'Search'}
            </button>
          )}
        </form>
        <div className={cn('flex items-center gap-3', mobile && 'mt-1 justify-between')}>
          <OnlineSourceSelector kind={kind} bookScope={bookScope} variant="ghost"
            className="h-[44px] min-w-0 rounded-xl px-1.5 text-sm font-semibold hover:bg-secondary/50" />
          <button type="button" onClick={onFilters} disabled={disabled} aria-label="Filters"
            className={cn('flex h-[44px] shrink-0 items-center gap-2 rounded-xl px-2 text-sm font-semibold hover:bg-secondary/50', hasFilters && 'text-primary')}>
            <SlidersHorizontal size={16} />Filters
            {hasFilters && <span aria-label="Filters active" className="size-2 rounded-full bg-primary" />}
          </button>
        </div>
        {!mobile && downloads}
      </div>
      {disabled && disabledMessage && <p className="pb-3 text-sm text-muted-foreground">{disabledMessage}</p>}
    </header>
  );
}
