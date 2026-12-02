import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { X, Download } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useState, useEffect, useRef } from 'react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { cn } from '@/lib/utils';
import { getProxyUrl, api } from '@/lib/tauri';
import {
  ensureCoverHostReady,
  isCoverHostCoolingDown,
  recordCoverHostFailure,
  recordCoverHostSuccess,
  requiresColdHostProbe,
} from '@/online-books/coverHostHealth';

export interface PreviewBook {
  title: string;
  author?: string;
  coverUrl?: string;
  format?: string;
  year?: number;
  language?: string;
  size?: string;
  mirrors?: string[];
  source: 'libgen' | 'gutenberg' | 'annas-archive' | 'royalroad' | 'scribblehub';
  downloadUrl: string; // The URL to download
  contentId?: string;
  downloadMode?: 'serialEpub';
}

const SOURCE_DISPLAY_NAMES: Record<PreviewBook['source'], string> = {
  libgen: 'LibGen',
  gutenberg: 'Project Gutenberg',
  'annas-archive': "Anna's Archive",
  royalroad: 'Royal Road',
  scribblehub: 'Scribble Hub',
};

interface OnlineBookSidePanelProps {
  book: PreviewBook;
  onClose: () => void;
  onDownload: () => void;
}

export function OnlineBookSidePanel({
  book,
  onClose,
  onDownload,
}: OnlineBookSidePanelProps) {
  const isMobile = useIsMobile();
  const dragControls = useDragControls();

  const [proxyUrl, setProxyUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const fallbackAttempted = useRef('');
  const [aaSources, setAaSources] = useState<{ hasDirect: boolean; hasMagnet: boolean; hasLibgenShard: boolean; hasZlibShard: boolean } | null>(null);

  useEffect(() => {
    // Reset state when book changes
    setImgError(false);
    setAaSources(null);
    fallbackAttempted.current = '';
  }, [book.downloadUrl, book.coverUrl]);

  useEffect(() => {
    setImgError(false);
    if (!book.coverUrl) {
      setProxyUrl(null);
      return;
    }

    let resolvedUrl: string;
    if (book.coverUrl.includes('shiori-proxy') || book.coverUrl.includes('source=')) {
      // Already-proxied URL (e.g. from a wishlist entry) — use as-is, never re-proxy.
      resolvedUrl = book.coverUrl;
    } else if (book.coverUrl.includes('libgen') || book.coverUrl.includes('libgen.li')) {
      resolvedUrl = getProxyUrl('libgen', book.coverUrl);
    } else if (book.coverUrl.includes('annas-archive')) {
      resolvedUrl = getProxyUrl('annas-archive', book.coverUrl);
    } else if (book.coverUrl.startsWith('http://') || book.coverUrl.startsWith('https://')) {
      resolvedUrl = getProxyUrl(book.source || 'generic', book.coverUrl);
    } else {
      resolvedUrl = book.coverUrl;
    }

    if (isCoverHostCoolingDown(resolvedUrl)) {
      setProxyUrl(null);
      setImgError(true);
      return;
    }

    if (requiresColdHostProbe(resolvedUrl)) {
      let active = true;
      setProxyUrl(null);
      void ensureCoverHostReady(resolvedUrl).then((ready) => {
        if (!active) return;
        if (ready) {
          setProxyUrl(resolvedUrl);
        } else {
          setProxyUrl(null);
          setImgError(true);
        }
      });
      return () => { active = false; };
    }

    setProxyUrl(resolvedUrl);
  }, [book.coverUrl, book.source]);

  useEffect(() => {
    if (book.source !== 'annas-archive') return;

    let active = true;

    api.annasArchiveBookSources(book.downloadUrl)
      .then((sources) => {
        if (active) setAaSources(sources);
      })
      .catch(() => {
        if (active) setAaSources(null);
      });

    return () => { active = false; };
  }, [book.source, book.downloadUrl]);

  useEffect(() => {
    if (book.coverUrl && !imgError) return;
    const key = `${book.downloadUrl}:${book.coverUrl ?? ''}:${book.title}:${book.author ?? ''}`;
    if (fallbackAttempted.current === key) return;
    fallbackAttempted.current = key;
    let active = true;

    import('@/online-books/openlibrary/api').then(({ fetchCoverForBook }) => {
      fetchCoverForBook(book.title, book.author).then(fallbackUrl => {
        if (!active) return;
        if (fallbackUrl && !isCoverHostCoolingDown(fallbackUrl)) {
          setProxyUrl(getProxyUrl('generic', fallbackUrl));
          setImgError(false);
        }
      });
    });

    return () => { active = false; };
  }, [book.downloadUrl, book.coverUrl, imgError, book.title, book.author]);

  return createPortal(
      <AnimatePresence>
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3 }}
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6"
        >
          {/* Backdrop */}
          <div 
            className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" 
            onClick={onClose}
          />

          {/* Side Panel */}
          <motion.div
            initial={isMobile ? { opacity: 0, y: "100%" } : { opacity: 0, scale: 0.95, y: 20 }}
            animate={isMobile ? { opacity: 1, y: 0 } : { opacity: 1, scale: 1, y: 0 }}
            exit={isMobile ? { opacity: 0, y: "100%" } : { opacity: 0, scale: 0.95, y: 20 }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            drag={isMobile ? "y" : false}
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={0.2}
            onDragEnd={(e, info) => {
              if (info.offset.y > 100 || info.velocity.y > 500) {
                onClose();
              }
            }}
            className={cn(
              "relative bg-background/95 backdrop-blur-xl border-border/50 shadow-2xl flex flex-col overflow-hidden",
              isMobile
                ? "fixed inset-x-0 bottom-0 h-[85vh] w-full rounded-t-2xl border-t border-l-0 border-r-0"
                : "w-full max-w-2xl max-h-[90vh] rounded-2xl border"
            )}
          >
            {isMobile && (
              <div 
                className="w-full flex justify-center pb-2 pt-3 z-30"
                onPointerDown={(e) => dragControls.start(e)}
                style={{ touchAction: 'none', cursor: 'grab' }}
              >
                <div className="w-12 h-1.5 rounded-full bg-border pointer-events-none" />
              </div>
            )}
            {/* Close button */}
            <button 
              onClick={onClose}
              className="absolute top-4 right-4 z-10 w-10 h-10 rounded-full bg-muted/50 hover:bg-muted flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

              <motion.div 
                className="flex-1 overflow-y-auto custom-scrollbar relative"
                variants={{ hidden: { opacity: 0 }, show: { opacity: 1, transition: { staggerChildren: 0.05, delayChildren: 0.1 } } }}
                initial="hidden" animate="show"
              >
              {/* Sticky Compact Header for Mobile/Scrolling */}
              <div className="sticky top-0 z-20 w-full bg-background/95 backdrop-blur-md border-b border-border/50 px-4 py-3 flex items-center justify-between shadow-sm transform transition-all duration-300">
                <div className="flex flex-col flex-1 min-w-0 pr-4">
                  <span className="font-serif font-bold text-foreground truncate text-sm">
                    {book.title}
                  </span>
                  {book.format && (
                    <span className="text-xs text-muted-foreground uppercase tracking-wider">
                      {book.format} • {book.size || 'Unknown size'}
                    </span>
                  )}
                </div>
                <button 
                  onClick={onDownload}
                  className="shrink-0 h-9 px-4 rounded-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold flex items-center justify-center gap-1.5 shadow-md transition-all text-xs active:scale-95"
                >
                  <Download className="w-3.5 h-3.5" />
                  {book.downloadMode === 'serialEpub' ? 'All chapters → EPUB' : 'Download Now'}
                </button>
              </div>

              {/* Header / Cover */}
              <motion.div className="relative pt-4 pb-6 px-4 sm:pt-6 sm:pb-8 sm:px-8 flex flex-col items-center border-b border-border/30" variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}>
                <div className="absolute inset-0 bg-gradient-to-b from-primary/5 to-transparent opacity-30 pointer-events-none" />
                
                <div className="relative w-28 sm:w-48 aspect-[2/3] rounded-xl overflow-hidden shadow-[0_10px_30px_rgba(0,0,0,0.35)] border border-border/50 mb-3 sm:mb-6 shrink-0">
                  {proxyUrl && !imgError ? (
                    <img 
                      src={proxyUrl} 
                      alt={book.title} 
                      className="w-full h-full object-cover" 
                      onLoad={() => recordCoverHostSuccess(proxyUrl)}
                      onError={() => {
                        recordCoverHostFailure(proxyUrl);
                        setImgError(true);
                      }}
                    />
                  ) : (
                    <div className="w-full h-full bg-muted flex items-center justify-center p-3 text-center">
                      <span className="font-serif text-xs sm:text-sm text-white/80 line-clamp-4">{book.title}</span>
                    </div>
                  )}
                  
                  {/* Glow behind cover */}
                  <div className="absolute inset-0 shadow-[inset_0_0_20px_rgba(255,255,255,0.1)] pointer-events-none" />
                </div>

                <h2 className="text-base sm:text-2xl font-bold text-foreground text-center leading-snug mb-1 sm:mb-2 font-serif max-w-lg">
                  {book.title}
                </h2>
                {book.author && (
                  <p className="text-muted-foreground text-xs sm:text-base text-center mb-2.5 sm:mb-4">
                    {book.author}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-3">
                  {book.format && (
                    <span className="px-2 py-0.5 sm:px-3 sm:py-1 rounded-full bg-muted/60 text-foreground/80 text-[10px] sm:text-xs font-semibold uppercase tracking-wider border border-border/50">
                      {book.format}
                    </span>
                  )}
                  {book.language && (
                    <span className="px-2 py-0.5 sm:px-3 sm:py-1 rounded-full bg-muted/60 text-foreground/80 text-[10px] sm:text-xs font-semibold uppercase tracking-wider border border-border/50">
                      {book.language}
                    </span>
                  )}
                  {book.size && (
                    <span className="px-2 py-0.5 sm:px-3 sm:py-1 rounded-full bg-muted/60 text-foreground/80 text-[10px] sm:text-xs font-semibold uppercase tracking-wider border border-border/50">
                      {book.size}
                    </span>
                  )}
                </div>
              </motion.div>

              {/* Actions (Main Download Button - Desktop only since mobile has sticky action) */}
              {!isMobile && (
                <motion.div className="p-4 sm:p-8 flex flex-col gap-3 sm:gap-4" variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}>
                  <button 
                    onClick={onDownload}
                    className="w-full py-3 sm:py-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold flex items-center justify-center gap-2 shadow-lg transition-all duration-300 text-sm sm:text-base active:scale-[0.98]"
                  >
                    <Download className="w-4 h-4 sm:w-5 sm:h-5" />
                    {book.downloadMode === 'serialEpub' ? 'All chapters → EPUB' : 'Download Now'}
                  </button>
                </motion.div>
              )}

              {/* Download route status for Anna's Archive books */}
              {book.source === 'annas-archive' && aaSources && (
                <motion.div className="px-8 pt-6" variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}>
                  <div className="flex flex-wrap items-center gap-2">
                    {aaSources && aaSources.hasMagnet && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold bg-emerald-500/10 text-emerald-400">
                        ⚡ Magnet available
                      </span>
                    )}
                    {aaSources && aaSources.hasLibgenShard && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold bg-emerald-500/10 text-emerald-400">
                        Torbox-ready · LibGen shard
                      </span>
                    )}
                    {aaSources && aaSources.hasDirect && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold bg-amber-500/10 text-amber-400">
                        Direct download (needs session cookie)
                      </span>
                    )}
                    {aaSources && !aaSources.hasMagnet && !aaSources.hasLibgenShard && aaSources.hasZlibShard && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold bg-amber-500/10 text-amber-400">
                        Z-Library only — needs session cookie
                      </span>
                    )}
                    {aaSources && !aaSources.hasMagnet && !aaSources.hasLibgenShard && !aaSources.hasDirect && !aaSources.hasZlibShard && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold bg-muted text-muted-foreground">
                        No public download routes — use 'View Details'
                      </span>
                    )}
                  </div>
                </motion.div>
              )}

              {/* Additional Info / Synopsis could go here if fetched */}
              <motion.div className="px-8 pb-8" variants={{ hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0 } }}>
                <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">About this edition</h3>
                <p className="text-foreground/70 leading-relaxed text-sm">
                  Source: <span className="capitalize text-foreground">{SOURCE_DISPLAY_NAMES[book.source]}</span>
                  <br/>
                  This book was found via global search and can be instantly added to your local Shiori library.
                </p>
              </motion.div>
            </motion.div>
          </motion.div>
        </motion.div>
      </AnimatePresence>,
      document.body
    )
}
