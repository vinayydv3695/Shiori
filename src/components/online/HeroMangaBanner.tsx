import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconBookOpen } from '@/components/icons/ShioriIcons';
import type { CarouselItem } from './ContentCarousel';
import { getProxyUrl, isAndroid } from '@/lib/tauri';
import { cn } from '@/lib/utils';

interface HeroMangaBannerProps {
  items: CarouselItem[];
  loading?: boolean;
  onReadClick?: (item: CarouselItem) => void;
  sourceId?: string;
}

export function HeroMangaBanner({ items, loading, onReadClick, sourceId = 'generic' }: HeroMangaBannerProps) {
  const [currentIndex, setCurrentIndex] = useState(0);

  // Auto rotate every 8 seconds
  useEffect(() => {
    if (!items || items.length <= 1) return;
    const interval = setInterval(() => {
      setCurrentIndex((prev) => (prev + 1) % Math.min(items.length, 5));
    }, 8000);
    return () => clearInterval(interval);
  }, [items]);

  if (loading) {
    return (
      <div className={cn(
        "relative w-full rounded-2xl md:rounded-3xl overflow-hidden bg-card/40 border border-border/40 animate-pulse",
        isAndroid ? "h-[190px] mb-5" : "h-[280px] sm:h-[320px] md:h-[360px] mb-8"
      )} />
    );
  }

  if (!items || items.length === 0) return null;

  const current = items[currentIndex] || items[0];
  const cover = current?.coverUrl ? getProxyUrl(sourceId, current.coverUrl) : null;

  const slideCount = Math.min(items.length, 5);

  const mobileHeroCard = (
    <div className={cn(
      "relative w-full h-[196px] rounded-2xl overflow-hidden group border border-border/60 bg-card shadow-md mb-5 select-none",
      !isAndroid && "sm:hidden"
    )}>
      {/* Soft ambient cover backdrop */}
      {cover && (
        <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
          <img
            key={current.id + '-manga-mobile-ambient'}
            src={cover}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover blur-2xl scale-125 opacity-45 dark:opacity-35 saturate-150 transition-all duration-700"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-card/90 via-card/75 to-card/55 dark:from-background/90 dark:via-background/72 dark:to-background/50" />
          <div className="absolute inset-0 bg-gradient-to-t from-card/90 via-transparent to-card/30 dark:from-background/90 dark:via-transparent dark:to-background/25" />
        </div>
      )}

      {/* Foreground Poster + Content */}
      <div className="relative z-10 h-full p-3.5 flex items-center gap-3.5">
        {cover && (
          <div
            onClick={() => onReadClick?.(current)}
            className="flex-shrink-0 w-[104px] h-[156px] rounded-xl overflow-hidden shadow-xl border border-white/15 bg-muted/40 cursor-pointer active:scale-[0.98] transition-transform"
          >
            <img
              src={cover}
              alt={current.title}
              className="w-full h-full object-cover"
            />
          </div>
        )}

        <div className="flex-1 min-w-0 h-full py-1 flex flex-col justify-between">
          {/* Top badge */}
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-primary/15 text-primary border border-primary/30 text-[10px] font-extrabold tracking-wider uppercase shrink-0">
              Spotlight
            </span>
            <span className="text-[11px] font-semibold text-muted-foreground tabular-nums truncate">
              {currentIndex + 1} / {slideCount}
            </span>
          </div>

          {/* Title & Subtitle */}
          <div className="space-y-1 min-w-0">
            <h2 className="text-[19px] leading-tight font-extrabold text-foreground tracking-tight line-clamp-2">
              {current.title}
            </h2>
            {current.subtitle && (
              <p className="text-xs font-medium text-muted-foreground line-clamp-1">
                {current.subtitle}
              </p>
            )}
          </div>

          {/* Bottom Row: Compact Read Now + Dots */}
          <div className="flex items-center justify-between gap-2">
            <Button
              size="sm"
              className="h-9 min-h-0 min-w-0 px-4 rounded-full max-md:rounded-full font-bold gap-1.5 shadow-md shadow-primary/25 active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90 text-xs cursor-pointer shrink-0"
              onClick={() => onReadClick?.(current)}
            >
              <IconBookOpen size={14} />
              Read Now
            </Button>

            {slideCount > 1 && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCurrentIndex((prev) => (prev - 1 + slideCount) % slideCount);
                  }}
                  className="w-7 h-7 rounded-full bg-card/75 border border-border/50 flex items-center justify-center text-foreground/85 active:scale-90 transition-transform"
                  aria-label="Previous featured manga"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <div className="flex items-center gap-1 px-1.5 py-1 rounded-full bg-card/65 border border-border/40">
                  {items.slice(0, 5).map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setCurrentIndex(i)}
                      className={cn(
                        "h-1.5 rounded-full transition-all duration-300 cursor-pointer",
                        i === currentIndex ? "w-3.5 bg-primary" : "w-1.5 bg-muted-foreground/35"
                      )}
                      aria-label={`Go to slide ${i + 1}`}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCurrentIndex((prev) => (prev + 1) % slideCount);
                  }}
                  className="w-7 h-7 rounded-full bg-card/75 border border-border/50 flex items-center justify-center text-foreground/85 active:scale-90 transition-transform"
                  aria-label="Next featured manga"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  // Dedicated Cinematic Compact Poster Banner for Android
  if (isAndroid) {
    return mobileHeroCard;
  }

  return (
    <>
      {mobileHeroCard}
      <div className="hidden sm:block relative w-full h-[280px] sm:h-[320px] md:h-[360px] rounded-3xl overflow-hidden group border border-border/60 bg-card shadow-lg backdrop-blur-xl mb-8 select-none">
      {/* Visible Manga Cover Backdrop on the right & center */}
      {cover && (
        <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
          {/* Soft ambient glow across the banner */}
          <div className="absolute inset-0 overflow-hidden">
            <img
              key={current.id + '-manga-ambient'}
              src={cover}
              alt=""
              aria-hidden="true"
              className="w-full h-full object-cover filter blur-3xl scale-125 opacity-30 dark:opacity-20 saturate-150 transition-all duration-700"
            />
          </div>

          {/* Main visible artwork spanning right side with seamless alpha fade mask */}
          <div className="absolute right-0 top-0 bottom-0 w-full sm:w-[80%] md:w-[70%] lg:w-[60%] h-full [mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.2)_25%,rgba(0,0,0,0.85)_60%,black_90%)] [-webkit-mask-image:linear-gradient(to_right,transparent_0%,rgba(0,0,0,0.2)_25%,rgba(0,0,0,0.85)_60%,black_90%)]">
            <img
              src={cover}
              alt=""
              className="w-full h-full object-cover object-top opacity-85 dark:opacity-75 transition-all duration-700 group-hover:scale-105"
            />
          </div>

          {/* Smooth multi-stop gradient masks for clean text contrast */}
          <div className="absolute inset-0 bg-gradient-to-r from-card via-card/85 sm:via-card/75 to-transparent dark:from-background dark:via-background/85 dark:to-transparent [mask-image:linear-gradient(to_right,black_0%,black_45%,transparent_90%)] [-webkit-mask-image:linear-gradient(to_right,black_0%,black_45%,transparent_90%)]" />
          <div className="absolute inset-0 bg-gradient-to-t from-card/60 via-transparent to-card/20 dark:from-background/60 dark:via-transparent dark:to-background/20" />
        </div>
      )}

      {/* Main Content Area */}
      <div className="relative z-10 h-full p-6 sm:p-8 md:p-10 flex items-center gap-6 md:gap-10">
        {/* Foreground Cover Card */}
        {cover && (
          <div className="hidden sm:block flex-shrink-0 w-36 md:w-44 aspect-[2/3] rounded-2xl overflow-hidden shadow-2xl border border-border/60 group-hover:scale-[1.02] transition-transform duration-500 bg-muted/40 relative">
            <img
              src={cover}
              alt={current.title}
              className="w-full h-full object-cover"
            />
          </div>
        )}

        {/* Text Details */}
        <div className="flex-1 min-w-0 max-w-2xl space-y-3 md:space-y-4">
          {/* Premium Spotlight Badge */}
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center px-3 py-1 rounded-full bg-primary/10 text-primary border border-primary/25 text-[11px] font-extrabold tracking-wider uppercase backdrop-blur-md shadow-xs">
              Featured Spotlight
            </span>
            <span className="text-xs font-bold text-muted-foreground/80">
              #{currentIndex + 1} of {Math.min(items.length, 5)}
            </span>
          </div>

          {/* Title */}
          <h1 className="text-2xl sm:text-3xl md:text-4xl font-extrabold text-foreground tracking-tight line-clamp-2 drop-shadow-sm">
            {current.title}
          </h1>

          {/* Subtitle / Author */}
          {current.subtitle && (
            <p className="text-sm md:text-base font-semibold text-foreground/80 line-clamp-1">
              {current.subtitle}
            </p>
          )}

          {/* Action Buttons */}
          <div className="pt-2 flex items-center gap-3">
            <Button
              size="lg"
              className="rounded-xl font-bold gap-2 shadow-md shadow-primary/20 hover:scale-105 transition-all duration-200 cursor-pointer active:scale-95 bg-primary text-primary-foreground hover:bg-primary/90"
              onClick={() => onReadClick?.(current)}
            >
              <IconBookOpen size={18} />
              Read Now
            </Button>
          </div>
        </div>

        {/* Carousel Navigation Controls */}
        {items.length > 1 && (
          <div className="absolute bottom-4 right-6 flex items-center gap-2 z-20">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCurrentIndex((prev) => (prev - 1 + Math.min(items.length, 5)) % Math.min(items.length, 5));
              }}
              className="w-8 h-8 rounded-full bg-card/85 hover:bg-card border border-border/50 backdrop-blur-md flex items-center justify-center text-foreground transition-all active:scale-90 shadow-xs cursor-pointer"
              aria-label="Previous featured manga"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            
            {/* Dots */}
            <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-card/60 backdrop-blur-md border border-border/40">
              {items.slice(0, 5).map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setCurrentIndex(i)}
                  className={cn(
                    "h-1.5 rounded-full transition-all duration-300 cursor-pointer",
                    i === currentIndex ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/60"
                  )}
                  aria-label={`Go to slide ${i + 1}`}
                />
              ))}
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCurrentIndex((prev) => (prev + 1) % Math.min(items.length, 5));
              }}
              className="w-8 h-8 rounded-full bg-card/85 hover:bg-card border border-border/50 backdrop-blur-md flex items-center justify-center text-foreground transition-all active:scale-90 shadow-xs cursor-pointer"
              aria-label="Next featured manga"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
