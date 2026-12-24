import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { api, isAndroid } from '@/lib/tauri';
import { Clock, BookOpen, Timer, Hourglass, Percent, ChevronUp } from 'lucide-react';
import type { BookReadingStats } from '@/lib/tauri';
import { 
  type ReadoutMode, 
  READOUT_MODES, 
  getStoredReadoutMode, 
  setStoredReadoutMode, 
  getStoredWpm, 
  recordReadingSample,
  calculateMinutesLeft, 
  formatTimeRemaining 
} from '@/lib/readingPacing';
import { ReaderTooltip } from './ReaderTooltip';
import { hapticTick } from '@/lib/haptics';

interface ReadingProgressIndicatorProps {
  bookId: number;
  progressPercentage: number;
  isVisible?: boolean;
  chapterWordCount?: number;
  chapterProgress?: number; // 0 to 1 fraction within current chapter
  totalChapters?: number;
  currentChapterIndex?: number;
  totalBookWords?: number;
  onNavigateToChapter?: (chapterIndex: number) => void;
  chapterTitles?: string[];
  pausePacing?: boolean;
}

export function ReadingProgressIndicator({
  bookId,
  progressPercentage,
  isVisible = true,
  chapterWordCount = 0,
  chapterProgress = 0,
  totalChapters = 1,
  currentChapterIndex = 0,
  totalBookWords = 0,
  onNavigateToChapter,
  chapterTitles, pausePacing = false,
}: ReadingProgressIndicatorProps) {
  const [initialStats, setInitialStats] = useState<BookReadingStats | null>(null);
  const [sessionMinutes, setSessionMinutes] = useState(0);
  const [mode, setMode] = useState<ReadoutMode>(getStoredReadoutMode);
  const [wpm, setWpm] = useState<number>(getStoredWpm);
  const [isScrubberOpen, setIsScrubberOpen] = useState(false);
  const [scrubIndex, setScrubIndex] = useState(currentChapterIndex);
  const closeScrubberTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isScrubberOpen) {
      setScrubIndex(currentChapterIndex);
    }
  }, [currentChapterIndex, isScrubberOpen]);

  useEffect(() => () => {
    if (closeScrubberTimerRef.current !== null) {
      window.clearTimeout(closeScrubberTimerRef.current);
    }
  }, []);

  const canScrub = !isAndroid && Boolean(onNavigateToChapter) && totalChapters > 1;

  const openScrubber = useCallback(() => {
    if (!canScrub) return;
    if (closeScrubberTimerRef.current !== null) {
      window.clearTimeout(closeScrubberTimerRef.current);
      closeScrubberTimerRef.current = null;
    }
    setScrubberOpenSafe(true);
  }, [canScrub]);

  function setScrubberOpenSafe(next: boolean) {
    setIsScrubberOpen(next);
  }

  const scheduleCloseScrubber = useCallback(() => {
    if (closeScrubberTimerRef.current !== null) {
      window.clearTimeout(closeScrubberTimerRef.current);
    }
    closeScrubberTimerRef.current = window.setTimeout(() => {
      setIsScrubberOpen(false);
    }, 180);
  }, []);

  const commitScrub = useCallback((targetIndex: number) => {
    if (!onNavigateToChapter) return;
    const clamped = Math.max(0, Math.min(totalChapters - 1, targetIndex));
    onNavigateToChapter(clamped);
  }, [onNavigateToChapter, totalChapters]);

  const position = useRef({currentChapterIndex, chapterProgress, chapterWordCount, pausePacing});
  position.current = {currentChapterIndex, chapterProgress, chapterWordCount, pausePacing};

  // Fetch initial total reading stats
  useEffect(() => {
    let mounted = true;
    api.getBookReadingStats(bookId)
      .then(stats => {
        if (mounted) setInitialStats(stats);
      })
      .catch(() => {});

    setSessionMinutes(0);
    let baseline = position.current;
    const reset = () => { baseline = position.current; };
    document.addEventListener('visibilitychange', reset);
    // Scrolling must not restart the ticker or count previously read words.
    const interval = setInterval(() => {
      const current = position.current;
      if (document.visibilityState === 'visible' && !current.pausePacing) {
        setSessionMinutes(m => m + 1);
        if (!baseline.pausePacing && baseline.currentChapterIndex === current.currentChapterIndex &&
            baseline.chapterWordCount === current.chapterWordCount && current.chapterWordCount > 50) {
          const words = Math.round(current.chapterWordCount * (current.chapterProgress - baseline.chapterProgress));
          if (words > 0) setWpm(recordReadingSample(words, 60));
        }
      }
      baseline = current;
    }, 60000);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', reset);
      clearInterval(interval);
    };
  }, [bookId]);

  // Dynamic pacing calculations
  const { chapterMinutesLeft, bookMinutesLeft } = useMemo(() => {
    // 1. Chapter time left
    const effectiveChapterWords = chapterWordCount > 0 ? chapterWordCount : 1800;
    const clampedChapterProgress = Math.min(1, Math.max(0, chapterProgress));
    const remainingChapterWords = Math.max(0, Math.round(effectiveChapterWords * (1 - clampedChapterProgress)));
    const chMins = calculateMinutesLeft(remainingChapterWords, wpm);

    // 2. Book time left
    let remainingBookWords = 0;
    const clampedOverallProgress = Math.min(1, Math.max(0, progressPercentage / 100));

    if (totalBookWords > 0) {
      remainingBookWords = Math.max(0, Math.round(totalBookWords * (1 - clampedOverallProgress)));
    } else if (totalChapters > 0) {
      const avgWordsPerChapter = chapterWordCount > 0 ? chapterWordCount : 2200;
      const estimatedTotalBookWords = avgWordsPerChapter * totalChapters;
      remainingBookWords = Math.max(0, Math.round(estimatedTotalBookWords * (1 - clampedOverallProgress)));
    }

    const bkMins = calculateMinutesLeft(remainingBookWords, wpm);

    return {
      chapterMinutesLeft: chMins,
      bookMinutesLeft: bkMins,
    };
  }, [chapterWordCount, chapterProgress, totalChapters, totalBookWords, progressPercentage, wpm]);

  // Total reading time in minutes
  const totalMinutes = Math.floor(((initialStats?.total_seconds || 0) / 60) + sessionMinutes);

  // Cycle to next readout mode
  const handleCycleMode = useCallback(() => {
    hapticTick();
    const curIdx = READOUT_MODES.indexOf(mode);
    const nextMode = READOUT_MODES[(curIdx + 1) % READOUT_MODES.length];
    setMode(nextMode);
    setStoredReadoutMode(nextMode);
  }, [mode]);

  if (!isVisible) return null;

  // Determine current label, icon, and tooltip description
  let icon = <Clock className="premium-progress-icon" size={13} />;
  let readoutText = '';
  let tooltipText = '';

  switch (mode) {
    case 'chapter':
      icon = <Timer className="premium-progress-icon text-amber-500" size={13} />;
      readoutText = `${formatTimeRemaining(chapterMinutesLeft, true)} left in ch`;
      tooltipText = 'Time left in chapter • Tap to cycle modes';
      break;
    case 'book':
      icon = <BookOpen className="premium-progress-icon text-primary" size={13} />;
      readoutText = `${formatTimeRemaining(bookMinutesLeft, true)} left in book`;
      tooltipText = 'Time left in book • Tap to cycle modes';
      break;
    case 'percent':
      icon = <Percent className="premium-progress-icon text-emerald-500" size={13} />;
      readoutText = `${Math.round(progressPercentage)}% completed`;
      tooltipText = 'Overall progress • Tap to cycle modes';
      break;
    case 'session':
      icon = <Hourglass className="premium-progress-icon text-rose-500" size={13} />;
      readoutText = `${sessionMinutes}m session (${totalMinutes}m total)`;
      tooltipText = 'Session reading time • Tap to cycle modes';
      break;
  }

  if (isAndroid) {
    const estimatedTotal = (totalChapters && totalChapters > 1)
      ? (totalBookWords > 0 ? Math.max(1, Math.round(totalBookWords / 250)) : totalChapters * 18)
      : Math.max(1, Math.round((totalBookWords || 50000) / 250));
    const currentEstPage = Math.max(1, Math.min(estimatedTotal, Math.round((progressPercentage / 100) * estimatedTotal) || 1));

    let displayText = `${currentEstPage} / ${estimatedTotal}`;
    if (mode === 'chapter') {
      displayText = `${formatTimeRemaining(chapterMinutesLeft, true)} left in ch`;
    } else if (mode === 'book') {
      displayText = `${formatTimeRemaining(bookMinutesLeft, true)} left in book`;
    } else if (mode === 'percent') {
      displayText = `${Math.round(progressPercentage)}%`;
    }

    return (
      <div
        className="fixed bottom-3.5 left-0 right-0 flex justify-center items-center z-30 pointer-events-auto"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        <button
          type="button"
          onClick={handleCycleMode}
          className="text-[11px] sm:text-xs font-medium text-foreground/50 hover:text-foreground/80 tracking-widest tabular-nums cursor-pointer transition-colors bg-transparent border-none py-1 px-3 select-none active:opacity-60"
          aria-label={tooltipText}
        >
          {displayText}
        </button>
      </div>
    );
  }

  const pillButton = (
    <ReaderTooltip content={tooltipText} side="top">
      <motion.button
        type="button"
        onClick={handleCycleMode}
        whileHover={{ scale: 1.03, y: -1 }}
        whileTap={{ scale: 0.95 }}
        transition={{ type: 'spring', stiffness: 420, damping: 25 }}
        className="premium-reading-progress-indicator select-none group"
        style={canScrub ? { position: 'static' } : undefined}
        aria-label={tooltipText}
      >
        <span className="premium-progress-icon-bubble">
          {icon}
        </span>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={mode}
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.15 }}
            className="premium-progress-text tabular-nums text-xs font-semibold tracking-tight"
          >
            {readoutText}
          </motion.span>
        </AnimatePresence>
      </motion.button>
    </ReaderTooltip>
  );

  if (!canScrub) {
    return pillButton;
  }

  const scrubTitle = chapterTitles?.[scrubIndex]?.trim() || '';

  return (
    <div
      className="pointer-events-auto"
      style={{
        position: 'absolute',
        bottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
        left: 'calc(24px + env(safe-area-inset-left, 0px))',
        zIndex: 45,
      }}
      onMouseEnter={openScrubber}
      onMouseLeave={scheduleCloseScrubber}
      onFocus={openScrubber}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          scheduleCloseScrubber();
        }
      }}
    >
      <AnimatePresence>
        {isScrubberOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={{ duration: 0.16 }}
            className="absolute bottom-full left-0 mb-2 w-72 rounded-2xl border border-[var(--ui-border,rgba(0,0,0,0.12))] bg-[var(--bg-elevated,#ffffff)]/95 backdrop-blur-xl p-3 shadow-xl text-[var(--text-primary)]"
            role="dialog"
            aria-label="Chapter scrubber"
          >
            <div className="flex items-center justify-between gap-2 text-xs font-medium mb-2">
              <span className="truncate">
                Ch. {scrubIndex + 1} / {totalChapters}
                {scrubTitle ? `: ${scrubTitle}` : ''}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={totalChapters - 1}
              value={scrubIndex}
              aria-label="Jump to chapter"
              onChange={(e) => setScrubIndex(Number(e.target.value))}
              onMouseUp={() => commitScrub(scrubIndex)}
              onTouchEnd={() => commitScrub(scrubIndex)}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  commitScrub(scrubIndex);
                }
              }}
              className="w-full accent-[var(--ui-focus,#3b82f6)] cursor-pointer"
            />
          </motion.div>
        )}
      </AnimatePresence>

      <div className="inline-flex items-center gap-1.5">
        {pillButton}
        <button
          type="button"
          onClick={() => setIsScrubberOpen((prev) => !prev)}
          aria-label="Toggle chapter scrubber"
          aria-expanded={isScrubberOpen}
          className="premium-reading-progress-indicator !p-1.5"
          style={{ position: 'static' }}
        >
          <ChevronUp
            size={13}
            className={`transition-transform duration-200 ${isScrubberOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>
    </div>
  );
}
