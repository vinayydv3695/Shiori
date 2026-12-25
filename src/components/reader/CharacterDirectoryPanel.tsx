import { SeriesMemory } from './SeriesMemory';
import { StoryExplorer } from './StoryExplorer';
import { useStoryBoundary, type StoryBoundary } from '@/lib/storyBoundary';
import { storyTimeline, type StoryEvent } from '@/lib/storyEvidence';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, type Variants } from 'framer-motion';
import { Search, Users, Sparkles, Loader2, BookOpen, Maximize2, X, Network, FileText, Edit3, RotateCcw } from 'lucide-react';
import { networkThrough, scanBookCharacterNetwork, type TrackedCharacter, type CharacterNetworkData, type StoryScanSession } from '@/lib/characterTracker';
import { useCharacterPortrait, type CharacterPortrait } from '@/lib/characterImageService';
import {
  getCharacterOverride, getHiddenCharacters, setCharacterHidden, visibleCast,
  removeCharacterOverride,
  applyOverridesToNetwork,
  type CharacterOverride,
} from '@/lib/characterOverrideService';
import { CharacterRemapModal } from './CharacterRemapModal';
import { CharacterNetworkGraph } from './CharacterNetworkGraph';
import { useAIStore } from '@/store/aiStore';
import { getCharacterRecap } from '@/lib/ai/aiClient';
import { useToastStore } from '@/store/toastStore';
import { api } from '@/lib/tauri';
import { ReaderTooltip } from './ReaderTooltip';
import {
  useReadingSettings,
  READER_THEME_COLORS,
  applyReaderThemeToElement,
  removeReaderThemeFromElement,
} from '@/store/premiumReaderStore';

interface CharacterDirectoryPanelProps {
  bookId: number;
  totalChapters: number;
  currentChapterIndex?: number;
  onNavigateToFirstMention: (chapterIndex: number, characterName: string, snippet?: string) => void;
  bookTitle?: string;
}

interface CharacterDetailModalProps {
  online: boolean;
  evidence: StoryEvent[];
  onHide: () => void;
  char: TrackedCharacter;
  portrait: CharacterPortrait;
  bookTitle?: string;
  bookId?: number;
  onClose: () => void;
  onNavigateToFirstMention: (chapterIndex: number, characterName: string, snippet?: string) => void;
  aiEnabled: boolean;
  onCharacterRemapped?: (originalName: string, override: CharacterOverride | null) => void;
}

/**
 * Convert character biography text into clean, digestible bullet points.
 */
export function formatDescriptionToPoints(description?: string): string[] {
  if (!description) return [];

  const text = description.trim();
  if (!text) return [];

  // If text already has linebreaks with bullets or distinct items
  if (text.includes('\n')) {
    const rawLines = text
      .split(/\r?\n+/)
      .map((l) => l.replace(/^[\s*•\-–—\d.)]+\s*/, '').trim())
      .filter((l) => l.length >= 8);
    if (rawLines.length >= 2) {
      return rawLines;
    }
  }

  // Protect honorifics, titles, abbreviations, and single initials before sentence splitting
  // e.g. "Monkey D. Dragon", "Dr. Kureha", "Capt. Kid", "Vol. 1"
  const protectedText = text
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|Capt|Gen|St|vs|Vol|Ch)\.\s+/gi, '$1__DOT__ ')
    .replace(/\b([A-Z])\.\s+(?=[A-Z])/g, '$1__DOT__ ');

  // Split on sentence boundary punctuation: period, exclamation, question mark
  const sentences = protectedText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“'‘])/g)
    .map((s) => s.replace(/__DOT__/g, '.').trim())
    .map((s) => s.replace(/^[\s*•\-–—\d.)]+\s*/, '').trim())
    .filter((s) => s.length >= 10);

  if (sentences.length >= 2) {
    return sentences;
  }

  return [text];
}

const modalSectionContainerVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1, // 0.1s stagger between sections
      delayChildren: 0.05,
    },
  },
};

const modalSectionItemVariants: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.28,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

const detailsListVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1, // 0.1s stagger between points
      delayChildren: 0.08,
    },
  },
};

const detailPointVariants: Variants = {
  hidden: { opacity: 0, x: -8 },
  visible: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.25,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

const directoryCardsContainerVariants: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.08,
      delayChildren: 0.04,
    },
  },
};

const directoryCardItemVariants: Variants = {
  hidden: { opacity: 0, y: 10, scale: 0.98 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.26,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

function CharacterDetailModal({
  online, evidence, onHide,
  char,
  portrait: initialPortrait,
  bookTitle,
  bookId,
  onClose,
  onNavigateToFirstMention,
  aiEnabled,
  onCharacterRemapped,
}: CharacterDetailModalProps) {
  const [isRemapOpen, setIsRemapOpen] = useState(false);
  const [currentOverride, setCurrentOverride] = useState<CharacterOverride | null>(() =>
    bookId ? getCharacterOverride(bookId, char.name) : null
  );

  const { portrait: fetchedPortrait, isLoading: isPortraitLoading } = useCharacterPortrait(
    char.name,
    char.firstMention?.sentenceSnippet,
    bookTitle, online
  );

  const portrait = useMemo(() => {
    return {
      imageUrl: initialPortrait?.imageUrl || fetchedPortrait?.imageUrl || null,
      nativeName: initialPortrait?.nativeName || fetchedPortrait?.nativeName,
      source: initialPortrait?.source || fetchedPortrait?.source,
      description: initialPortrait?.description || fetchedPortrait?.description,
    };
  }, [initialPortrait, fetchedPortrait]);

  const displayName = currentOverride?.resolvedName || char.name;
  const localEdit = currentOverride?.source === 'custom';
  const displayNativeName = online || localEdit ? currentOverride?.nativeName || portrait.nativeName : undefined;
  const displayImageUrl = !online ? null : currentOverride?.imageUrl !== undefined ? currentOverride.imageUrl : portrait.imageUrl;
  const displaySource = currentOverride?.source || portrait.source;
  const displayDescription = !online && !localEdit ? undefined : currentOverride?.description !== undefined ? currentOverride.description : portrait.description;

  const [aiRecapLoading, setAiRecapLoading] = useState(false);
  const [aiRecap, setAiRecap] = useState<string | null>(null);
  const [modalAspectRatio, setModalAspectRatio] = useState<number | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const readerTheme = useReadingSettings((s) => s.theme) || 'paper';

  // Apply reader theme to the portalled modal DOM node
  useEffect(() => {
    const el = modalRef.current;
    if (!el) return;
    applyReaderThemeToElement(el, readerTheme);
    return () => {
      removeReaderThemeFromElement(el);
    };
  }, [readerTheme]);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRemapOpen) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, isRemapOpen]);

  const themeVars = (READER_THEME_COLORS[readerTheme] || READER_THEME_COLORS.paper) as React.CSSProperties;

  const points = useMemo(() => {
    return formatDescriptionToPoints(displayDescription);
  }, [displayDescription]);

  const handleAIRecap = async () => {
    if (aiRecapLoading) return;
    setAiRecapLoading(true);
    try {
      const recap = await getCharacterRecap(displayName, { selectedText: evidence.map(e => e.quote).join('\n') || char.firstMention.sentenceSnippet });
      setAiRecap(recap);
    } catch (err) {
      useToastStore.getState().addToast({
        title: 'Could not fetch character recap',
        description: String(err),
        variant: 'error',
      });
    } finally {
      setAiRecapLoading(false);
    }
  };

  const modalContent = (
    <div
      ref={modalRef}
      data-reader-theme={readerTheme}
      style={themeVars}
      className="fixed inset-0 z-[2000000] flex items-center justify-center p-4 sm:p-6 bg-black/65 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 12 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-lg max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[color-mix(in_srgb,var(--ui-border)_85%,transparent)] shadow-2xl overflow-hidden font-sans"
      >
        {/* Header / Close button */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3 shrink-0 border-b border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)]">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold tracking-wider uppercase text-[var(--ui-focus)] flex items-center gap-1.5">
              <Users size={14} />
              Character Dossier
            </span>
            {displaySource && (
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[color-mix(in_srgb,var(--ui-focus)_12%,var(--bg-secondary))] text-[var(--ui-focus)] border border-[color-mix(in_srgb,var(--ui-focus)_25%,transparent)] capitalize">
                {displaySource === 'anilist' ? 'AniList' : displaySource === 'fandom' ? 'Fandom' : displaySource === 'custom' ? 'Custom' : 'Wikipedia'}
              </span>
            )}
            <ReaderTooltip content="Change or search correct character">
              <button
                type="button"
                onClick={() => setIsRemapOpen(true)}
                className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] text-[var(--ui-focus)] hover:bg-[color-mix(in_srgb,var(--ui-focus)_22%,transparent)] border border-[color-mix(in_srgb,var(--ui-focus)_30%,transparent)] transition-all flex items-center gap-1 cursor-pointer"
              >
                <Edit3 size={11} />
                <span>{currentOverride ? 'Change Match' : 'Fix Character'}</span>
              </button>
            </ReaderTooltip>
          </div>
          <ReaderTooltip content="Close (Esc)" side="bottom">
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </ReaderTooltip>
        </div>

        {/* Scrollable Content Body with 0.1s Staggered Smooth Entrance */}
        <motion.div
          variants={modalSectionContainerVariants}
          initial="hidden"
          animate="visible"
          className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
        >
          {/* Full Portrait Stage (Adaptive Box Sized to Picture Layout, NO CUTOFF) */}
          <motion.div variants={modalSectionItemVariants}>
            {displayImageUrl ? (
              <div className="flex justify-center w-full my-1">
                <div
                  className="relative rounded-2xl bg-gradient-to-b from-[color-mix(in_srgb,var(--ui-focus)_10%,var(--bg-secondary))] to-[var(--bg-secondary)] border border-[color-mix(in_srgb,var(--ui-border)_65%,transparent)] flex items-center justify-center p-3 shadow-inner overflow-hidden transition-all duration-300"
                  style={{
                    maxHeight: '315px',
                    width: modalAspectRatio
                      ? `${Math.min(380, Math.max(160, Math.round(290 * Math.max(0.42, Math.min(1.4, modalAspectRatio)))))}px`
                      : '220px',
                  }}
                >
                  <img
                    src={displayImageUrl}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    onLoad={(e) => {
                      const { naturalWidth, naturalHeight } = e.currentTarget;
                      if (naturalWidth && naturalHeight) {
                        setModalAspectRatio(naturalWidth / naturalHeight);
                      }
                    }}
                    className="max-h-[290px] w-auto max-w-full object-contain mx-auto drop-shadow-lg select-none"
                  />
                </div>
              </div>
            ) : (
              <div
                className="w-full h-32 rounded-2xl flex items-center justify-center text-3xl font-serif font-black select-none text-[var(--text-primary)] shadow-inner"
                style={{ background: char.avatarColor }}
              >
                {displayName.slice(0, 2).toUpperCase()}
              </div>
            )}
          </motion.div>

          {/* Names and Statistics */}
          <motion.div variants={modalSectionItemVariants} className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-2xl font-bold font-serif text-[var(--text-primary)] my-0 tracking-tight">
                {displayName}
              </h3>
              {displayNativeName && (
                <span
                  lang="ja"
                  style={{ fontFamily: 'var(--font-cjk, sans-serif)' }}
                  className="px-2 py-0.5 rounded-md text-xs font-semibold bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] text-[var(--text-secondary)] select-none tracking-normal"
                >
                  {displayNativeName}
                </span>
              )}
              <ReaderTooltip content="Change or search correct character">
                <button
                  type="button"
                  onClick={() => setIsRemapOpen(true)}
                  className="p-1.5 rounded-xl text-[var(--text-tertiary)] hover:text-[var(--ui-focus)] hover:bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] transition-all cursor-pointer"
                  aria-label="Change character"
                >
                  <Edit3 size={15} />
                </button>
              </ReaderTooltip>
            </div>
            {currentOverride && (
              <div className="flex items-center gap-2 pt-0.5">
                <span className="text-[10.5px] font-medium text-amber-500 bg-amber-500/10 px-2 py-0.5 rounded-lg border border-amber-500/20">
                  Remapped from "{currentOverride.originalName}"
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (bookId) removeCharacterOverride(bookId, currentOverride.originalName, bookTitle);
                    setCurrentOverride(null);
                    onCharacterRemapped?.(char.name, null);
                  }}
                  className="text-[10.5px] font-semibold text-[var(--text-tertiary)] hover:text-rose-500 underline cursor-pointer flex items-center gap-1"
                >
                  <RotateCcw size={10} />
                  Revert
                </button>
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap text-xs text-[var(--text-secondary)] font-medium">
              <span className="px-2.5 py-1 rounded-xl bg-[color-mix(in_srgb,var(--bg-secondary)_90%,var(--bg-elevated))] border border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)]">
                <strong className="text-[var(--text-primary)] font-semibold">{char.totalMentions}</strong> {char.totalMentions === 1 ? 'mention' : 'mentions'}
              </span>
              <span className="px-2.5 py-1 rounded-xl bg-[color-mix(in_srgb,var(--bg-secondary)_90%,var(--bg-elevated))] border border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)]">
                <strong className="text-[var(--text-primary)] font-semibold">{char.chapters.length}</strong> {char.chapters.length === 1 ? 'chapter' : 'chapters'}
              </span>
              <span className="px-2.5 py-1 rounded-xl bg-[color-mix(in_srgb,var(--bg-secondary)_90%,var(--bg-elevated))] border border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)]">
                First in <strong className="text-[var(--text-primary)] font-semibold">Ch. {char.firstMention.chapterIndex + 1}</strong>
              </span>
            </div>
          </motion.div>

          {/* Description / Biography in Points */}
          <motion.div variants={modalSectionItemVariants} className="space-y-2 pt-1">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                <FileText size={13} className="text-[var(--ui-focus)]" />
                Recent passages
              </h4>
              {points.length > 1 && (
                <span className="text-[10px] font-semibold text-[var(--text-tertiary)] px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)]">
                  {points.length} points
                </span>
              )}
            </div>

            {evidence.map((event, i) => (
              <button key={i} className="block w-full text-left rounded-xl border border-[var(--ui-border)] p-3 text-xs"
                onClick={() => { onClose(); onNavigateToFirstMention(event.chapter, char.firstForm || char.name, event.quote); }}>
                <span className="block font-semibold text-[var(--ui-focus)] mb-1">Ch. {event.chapter + 1} · {event.names.filter(n => n !== char.name).join(', ') || 'First mention'} ↗</span>
                <span className="font-serif leading-relaxed">{event.quote}</span>
              </button>
            ))}
            {points.length > 0 ? (
              <details className="text-xs text-[var(--text-secondary)]">
                <summary className="cursor-pointer py-2">{localEdit ? 'My notes' : 'Show biography · may contain spoilers'}</summary>
              <div className="p-4 rounded-2xl bg-[color-mix(in_srgb,var(--bg-secondary)_75%,var(--bg-elevated))] border border-[color-mix(in_srgb,var(--ui-border)_65%,transparent)] shadow-2xs">
                <motion.ul
                  variants={detailsListVariants}
                  initial="hidden"
                  animate="visible"
                  className="space-y-3"
                >
                  {points.map((point, idx) => (
                    <motion.li
                      key={idx}
                      variants={detailPointVariants}
                      className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-[var(--text-primary)] font-sans"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--ui-focus)] shrink-0 mt-2 ring-3 ring-[color-mix(in_srgb,var(--ui-focus)_25%,transparent)]" />
                      <span className="flex-1">{point}</span>
                    </motion.li>
                  ))}
                </motion.ul>
              </div>
            </details>
            ) : isPortraitLoading ? (
              <div className="p-4 rounded-2xl bg-[var(--bg-secondary)] border border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)] text-xs text-[var(--text-secondary)] flex items-center justify-center gap-2">
                <Loader2 size={13} className="animate-spin text-[var(--ui-focus)]" />
                <span>Fetching character details & dossier...</span>
              </div>
            ) : null}
          </motion.div>

          <button type="button" onClick={onHide}
            className="w-full rounded-xl border border-[var(--ui-border)] p-3 text-xs text-[var(--text-secondary)]">
            Hide from this book’s cast
          </button>

          {/* AI Memory Recall (if triggered) */}
          {aiRecap && (
            <motion.div
              variants={modalSectionItemVariants}
              className="p-3.5 rounded-2xl bg-[color-mix(in_srgb,var(--ui-focus)_10%,var(--bg-elevated))] border border-[var(--ui-focus)] text-xs leading-relaxed text-[var(--text-primary)] font-serif italic space-y-1.5 shadow-xs"
            >
              <div className="flex items-center gap-1.5 text-[var(--ui-focus)] font-bold font-sans not-italic text-[11px]">
                <Sparkles size={12} /> AI Memory Recall:
              </div>
              <p className="my-0 leading-relaxed">{aiRecap}</p>
            </motion.div>
          )}

          {/* Book Introduction Quote */}
          {char.firstMention?.sentenceSnippet && (
            <motion.div variants={modalSectionItemVariants} className="space-y-1.5 pt-1">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                <BookOpen size={12} className="text-[var(--ui-focus)]" />
                First Mention in Book
              </h4>
              <div className="relative p-3.5 rounded-2xl bg-[color-mix(in_srgb,var(--bg-secondary)_70%,var(--bg-elevated))] border-l-4 border-[var(--ui-focus)] border-y border-r border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)] text-xs leading-relaxed text-[var(--text-primary)] font-serif italic shadow-2xs">
                “{char.firstMention.sentenceSnippet.replace(/^[\s"“'‘]+|[\s"”'’]+$/g, '')}”
              </div>
            </motion.div>
          )}
        </motion.div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 shrink-0 border-t border-[color-mix(in_srgb,var(--ui-border)_50%,transparent)] bg-[color-mix(in_srgb,var(--bg-secondary)_50%,var(--bg-elevated))] flex flex-wrap items-center justify-between gap-3">
          {aiEnabled && (
            <button
              type="button"
              onClick={handleAIRecap}
              disabled={aiRecapLoading}
              className="text-xs text-[var(--ui-focus)] hover:underline flex items-center gap-1.5 font-semibold cursor-pointer disabled:opacity-50"
            >
              {aiRecapLoading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
              {aiRecap ? 'Regenerate Recap' : `Ask AI about ${char.name}`}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              onNavigateToFirstMention(char.firstMention.chapterIndex, char.firstForm || char.originalExtractedName || char.name, char.firstMention.sentenceSnippet);
              onClose();
            }}
            className="px-4 py-2.5 rounded-xl text-xs font-bold bg-[var(--ui-focus)] text-white hover:opacity-90 shadow-sm transition-all cursor-pointer flex items-center gap-2 ml-auto active:scale-98"
          >
            <BookOpen size={13} />
            Jump to First Mention (Ch. {char.firstMention.chapterIndex + 1})
          </button>
        </div>

        {/* Character Remap Modal */}
        {bookId && isRemapOpen && (
          <CharacterRemapModal
            isOpen={isRemapOpen}
            onClose={() => setIsRemapOpen(false)}
            originalName={char.originalExtractedName || char.name}
            currentDisplayName={displayName}
            bookId={bookId}
            bookTitle={bookTitle}
            activeOverride={currentOverride}
            onRemapComplete={(ov) => {
              setCurrentOverride(ov);
              onCharacterRemapped?.(char.name, ov);
            }}
            onRevertComplete={() => {
              setCurrentOverride(null);
              onCharacterRemapped?.(char.name, null);
            }}
          />
        )}
      </motion.div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : null;
}

function CharacterItem({
  online,
  char,
  bookTitle,
  aiEnabled,
  aiRecapLoading,
  onAIRecap,
  onNavigateToFirstMention,
  onOpenDetail,
}: {
  online: boolean;
  char: TrackedCharacter;
  bookTitle?: string;
  aiEnabled: boolean;
  aiRecapLoading: boolean;
  onAIRecap: (name: string, e: React.MouseEvent) => void;
  onNavigateToFirstMention: (chapterIndex: number, characterName: string, snippet?: string) => void;
  onOpenDetail: (char: TrackedCharacter, portrait: CharacterPortrait) => void;
}) {
  const { portrait, isLoading: isPortraitLoading } = useCharacterPortrait(
    char.name,
    char.firstMention?.sentenceSnippet,
    bookTitle, online
  );
  const [imageError, setImageError] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);

  const containerStyle = useMemo(() => {
    if (!aspectRatio) return { width: '48px', height: '52px' };
    const clampedRatio = Math.max(0.48, Math.min(1.35, aspectRatio));
    const width = Math.round(52 * clampedRatio);
    return {
      width: `${Math.max(30, Math.min(68, width))}px`,
      height: '52px',
    };
  }, [aspectRatio]);

  const getInitials = (name: string): string => {
    const parts = name.replace(/^(Mr|Mrs|Ms|Miss|Dr|Lord|Lady|Sir|Captain|Professor)\.?\s+/i, '').split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return (name[0] || '?').toUpperCase();
  };

  const hasImage = Boolean(portrait.imageUrl && !imageError);

  return (
    <motion.div
      key={char.name}
      variants={directoryCardItemVariants}
      whileHover={{ y: -2, scale: 1.008 }}
      whileTap={{ scale: 0.992 }}
      className="group p-3 rounded-2xl bg-[var(--bg-elevated)] border border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)] hover:border-[color-mix(in_srgb,var(--ui-focus)_60%,transparent)] hover:bg-[color-mix(in_srgb,var(--ui-focus)_3%,var(--bg-elevated))] transition-all shadow-2xs space-y-2.5"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          {/* Character Portrait (Adaptive Box Sized to Picture Layout with Tooltip) */}
          <ReaderTooltip content="View character and passages" side="top">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDetail(char, portrait);
              }}
              style={containerStyle}
              className="relative shrink-0 overflow-hidden shadow-2xs border border-[color-mix(in_srgb,var(--ui-border)_80%,transparent)] bg-[color-mix(in_srgb,var(--bg-secondary)_70%,var(--bg-elevated))] flex items-center justify-center p-1 rounded-2xl cursor-pointer hover:ring-2 hover:ring-[color-mix(in_srgb,var(--ui-focus)_70%,transparent)] hover:scale-[1.03] transition-all group/avatar"
            >
              {hasImage ? (
                <>
                  <img
                    src={portrait.imageUrl!}
                    alt={char.name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onLoad={(e) => {
                      const { naturalWidth, naturalHeight } = e.currentTarget;
                      if (naturalWidth && naturalHeight) {
                        setAspectRatio(naturalWidth / naturalHeight);
                      }
                    }}
                    onError={() => setImageError(true)}
                    className="w-full h-full object-contain drop-shadow-xs group-hover/avatar:scale-105 transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] opacity-0 group-hover/avatar:opacity-100 flex items-center justify-center transition-opacity rounded-2xl pointer-events-none">
                    <Maximize2 size={11} className="text-[var(--ui-focus)] drop-shadow" />
                  </div>
                </>
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center text-xs font-serif font-black select-none text-[var(--text-primary)] transition-all rounded-xl"
                  style={{
                    background: `linear-gradient(135deg, color-mix(in srgb, var(--ui-focus) 18%, var(--bg-secondary)), color-mix(in srgb, var(--ui-focus) 6%, var(--bg-elevated)))`,
                  }}
                >
                  {getInitials(char.name)}
                </div>
              )}
              {isPortraitLoading && !hasImage && (
                <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] animate-pulse" />
              )}
            </button>
          </ReaderTooltip>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenDetail(char, portrait)}
                className="text-[13px] font-bold text-[var(--text-primary)] group-hover:text-[var(--ui-focus)] transition-colors truncate my-0 text-left cursor-pointer hover:underline"
              >
                {char.name}
              </button>
              {portrait.nativeName && (
                <span
                  lang="ja"
                  style={{ fontFamily: 'var(--font-cjk, sans-serif)' }}
                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)] text-[var(--text-tertiary)] shrink-0 select-none tracking-normal"
                >
                  {portrait.nativeName}
                </span>
              )}
              {char.originalExtractedName && char.originalExtractedName !== char.name && (
                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/25 shrink-0 select-none">
                  Mapped
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5 text-[11px] text-[var(--text-tertiary)] font-medium">
              <span className="px-1.5 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--text-primary)_5%,var(--bg-secondary))] text-[10px] font-semibold text-[var(--text-secondary)]">
                {char.totalMentions} {char.totalMentions === 1 ? 'mention' : 'mentions'}
              </span>
              <span>·</span>
              <span>
                {char.chapters.length} {char.chapters.length === 1 ? 'chapter' : 'chapters'}
              </span>
            </div>
          </div>
        </div>

        {/* AI Recap button if AI is enabled */}
        {aiEnabled && (
          <ReaderTooltip content="Recap from earlier passages" side="top">
            <button
              type="button"
              onClick={(e) => onAIRecap(char.name, e)}
              disabled={aiRecapLoading}
              className="px-2 py-1 rounded-xl text-[10px] font-bold text-[var(--ui-focus)] bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--ui-focus)_20%,transparent)] transition-all flex items-center gap-1 cursor-pointer shrink-0 active:scale-95"
            >
              {aiRecapLoading ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <Sparkles size={11} />
              )}
              <span>Recap</span>
            </button>
          </ReaderTooltip>
        )}
      </div>

      {/* Introduction Quote */}
      {char.firstMention?.sentenceSnippet && (
        <div className="space-y-1">
          <div className="flex items-center gap-1 text-[10px] font-bold text-[var(--ui-focus)] uppercase tracking-wider">
            <BookOpen size={10} />
            <span>Introduction</span>
          </div>
          <div className="relative pl-3 pr-2.5 py-2 rounded-xl bg-[color-mix(in_srgb,var(--text-primary)_3%,var(--bg-secondary))] border-l-2 border-[color-mix(in_srgb,var(--ui-focus)_70%,transparent)] text-[11px] text-[var(--text-secondary)] font-serif italic leading-relaxed line-clamp-2 select-text">
            <span className="opacity-60 text-xs mr-0.5 font-sans">“</span>
            {char.firstMention.sentenceSnippet.replace(/^[\s"“'‘]+|[\s"”'’]+$/g, '')}
            <span className="opacity-60 text-xs ml-0.5 font-sans">”</span>
          </div>
        </div>
      )}

      {/* Jump to first mention button */}
      <button
        type="button"
        onClick={() => onNavigateToFirstMention(char.firstMention.chapterIndex, char.firstForm || char.originalExtractedName || char.name, char.firstMention.sentenceSnippet)}
        className="w-full py-1.5 px-3 rounded-xl bg-[color-mix(in_srgb,var(--text-primary)_4%,var(--bg-secondary))] hover:bg-[var(--ui-focus)] hover:text-white border border-[color-mix(in_srgb,var(--ui-border)_60%,transparent)] hover:border-transparent text-xs font-semibold text-[var(--text-primary)] transition-all flex items-center justify-between cursor-pointer shadow-2xs group/btn active:scale-98"
      >
        <span className="flex items-center gap-1.5">
          <BookOpen size={12} className="text-[var(--ui-focus)] group-hover/btn:text-white transition-colors" />
          <span>Jump to First Mention</span>
        </span>
        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--text-primary)_6%,transparent)] group-hover/btn:bg-white/20 font-mono">
          Ch. {char.firstMention.chapterIndex + 1}
        </span>
      </button>
    </motion.div>
  );
}

export function CharacterDirectoryPanel(props: CharacterDirectoryPanelProps) {
  const session = useRef<StoryScanSession>({});
  const boundary = useStoryBoundary(props.bookId, props.currentChapterIndex ?? 0);
  if (!boundary) return <p role="status" className="text-xs">Finding your place…</p>;
  return <ReadCharacters key={props.bookId + ':' + boundary.chapter} {...props} boundary={boundary} session={session.current} />;
}

function ReadCharacters({
  boundary, session,
  bookId,
  totalChapters,

  onNavigateToFirstMention,
  bookTitle: initialBookTitle,
}: CharacterDirectoryPanelProps & { boundary: StoryBoundary; session: StoryScanSession }) {
  const currentChapterIndex = Math.max(0,boundary.chapter - Number(!boundary.prefix));
  const [online, setOnline] = useState(false);
  const [raw, setRaw] = useState<CharacterNetworkData>({ characters: [], edges: [] });
  const [corrections, refreshCorrections] = React.useReducer((n: number) => n+1, 0);
  const [attempt, retry] = React.useReducer((n: number) => n+1, 0);
  const networkData = useMemo(() => applyOverridesToNetwork(bookId, raw), [bookId, raw, corrections]);
  const [hidden, setHidden] = useState(() => getHiddenCharacters(bookId));
  const indexed = useMemo(() => networkThrough(networkData, currentChapterIndex), [networkData, currentChapterIndex]);
  const current = useMemo(() => visibleCast(indexed, hidden), [indexed, hidden]);
  const restorable = indexed.characters.filter(c => hidden.includes(c.name));
  function changeVisibility(name: string, hide: boolean) {
    try {
      setCharacterHidden(bookId, name, hide);
      setHidden(getHiddenCharacters(bookId));
      setSelectedDetail(null);
      setIsGraphFullscreen(false);
      setViewMode('list');
      setSearchQuery('');
      setAiRecapResult(null);
    } catch {
      useToastStore.getState().addToast({ title: 'Could not save cast changes on this device', variant: 'error' });
    }
  }
  const characters = current.characters;
  const evidenceFor = (name: string) => storyTimeline(current)
    .filter(event => !event.introduction && event.names.includes(name)).slice(-3).reverse();
  const [viewMode, setViewMode] = useState<'list' | 'network' | 'timeline' | 'family' | 'series'>('list');
  const [isGraphFullscreen, setIsGraphFullscreen] = useState(false);
  const [bookTitle, setBookTitle] = useState<string>(initialBookTitle || '');
  const [isLoading, setIsLoading] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [aiRecapLoading, setAiRecapLoading] = useState<string | null>(null);
  const [aiRecapResult, setAiRecapResult] = useState<{ name: string; text: string } | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<{
    char: TrackedCharacter;
    portrait: CharacterPortrait;
  } | null>(null);

  const aiEnabled = useAIStore((s) => s.enabled);
  const readerTheme = useReadingSettings((s) => s.theme) || 'paper';
  const themeVars = (READER_THEME_COLORS[readerTheme] || READER_THEME_COLORS.paper) as React.CSSProperties;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setIsLoading(true);
    setScanProgress(0);
    setRaw({ characters: [], edges: [] });
    async function scan() {
      const book = await api.getBook(bookId).catch(() => null);
      if (signal.aborted) return;
      setBookTitle(initialBookTitle || book?.title || '');
      const revision = book ? JSON.stringify([book.uuid, book.file_hash || book.modified_date, book.file_size]) : '';
      const data = await scanBookCharacterNetwork(bookId, totalChapters, setScanProgress, revision, signal, attempt > 0, boundary, session);
      if (!signal.aborted) setRaw(data);
    }
    scan().catch(() => {
      if (!signal.aborted) setRaw({ characters: [], edges: [], skippedChapters: [0] });
    }).finally(() => { if (!signal.aborted) setIsLoading(false); });
    return () => controller.abort();
  }, [bookId, initialBookTitle, totalChapters, attempt, boundary, session]);

  useEffect(() => {
    const handleOverrideChanged = () => refreshCorrections();
    window.addEventListener('shiori-character-overrides-changed', handleOverrideChanged);
    return () => window.removeEventListener('shiori-character-overrides-changed', handleOverrideChanged);
  }, []);

  const filteredCharacters = useMemo(() => {
    if (!searchQuery.trim()) return characters;
    const q = searchQuery.toLowerCase();
    return characters.filter((c) => c.name.toLowerCase().includes(q));
  }, [characters, searchQuery]);

  const handleAIRecap = async (name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (aiRecapLoading) return;

    setAiRecapLoading(name);
    try {
      const recap = await getCharacterRecap(name, {
        selectedText: evidenceFor(name).map(e => e.quote).join('\n') ||
          characters.find(c => c.name === name)?.firstMention.sentenceSnippet,
      });
      setAiRecapResult({ name, text: recap });
    } catch (err) {
      useToastStore.getState().addToast({
        title: 'Could not fetch character recap',
        description: String(err),
        variant: 'error',
      });
    } finally {
      setAiRecapLoading(null);
    }
  };

  return (
    <div className="premium-sidebar-panel space-y-3">
      <div className="grid grid-cols-2 gap-1 rounded-xl p-1 bg-[var(--bg-secondary)]">
        {([['list','Characters'],['network','Relationship web'],['timeline','Timeline'],['family','Family tree'],['series','Series memory']] as const).map(([id,label]) =>
          <button key={id} type="button" aria-pressed={viewMode === id}
            onClick={() => { setViewMode(id); setIsGraphFullscreen(id === 'network'); }}
            className="last:col-span-2 py-2 px-1 rounded-lg text-xs font-semibold text-[var(--text-secondary)] aria-pressed:bg-[var(--bg-elevated)] aria-pressed:text-[var(--ui-focus)]">
            {label}
          </button>)}
      </div>
      <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
        <input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} />
        Online portraits · may reveal spoilers
      </label>

      {isLoading && (
        <div className="p-3 rounded-2xl bg-[var(--bg-secondary)] border border-[var(--ui-border)] space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5 font-medium">
              <Loader2 size={13} className="animate-spin text-[var(--ui-focus)]" />
              Indexing characters & relationships...
            </span>
            <span className="font-mono text-[11px] font-bold">{scanProgress}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[var(--ui-border)] overflow-hidden">
            <div
              className="h-full bg-[var(--ui-focus)] transition-all duration-300 rounded-full"
              style={{ width: `${scanProgress}%` }}
            />
          </div>
        </div>
      )}

      {!isLoading && (
        <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
          <span role="status">{raw.skippedChapters?.length
            ? `Incomplete scan · ${raw.skippedChapters.length} skipped`
            : boundary.prefix ? `Ch. ${boundary.chapter + 1} · before this page` : boundary.chapter ? `Through chapter ${boundary.chapter}` : 'No earlier passages yet'}</span>
          <button type="button" onClick={retry} className="flex items-center gap-1 p-2 text-[var(--ui-focus)]">
            <RotateCcw size={12}/> {raw.skippedChapters?.length ? 'Retry' : 'Rescan'}
          </button>
        </div>
      )}
      {!isLoading && (viewMode === 'timeline' || viewMode === 'family') &&
        <StoryExplorer key={viewMode} mode={viewMode} data={current} jump={onNavigateToFirstMention} />}
      {!isLoading && viewMode === 'series' &&
        <SeriesMemory id={bookId} current={current} boundary={boundary} jump={onNavigateToFirstMention} />}
      {/* Mode 1: Interactive Relationship Network Launcher */}
      {viewMode === 'network' && (
        <div className="p-4 rounded-2xl bg-[var(--bg-elevated)] border border-[color-mix(in_srgb,var(--ui-border)_70%,transparent)] shadow-2xs space-y-3.5 text-center my-1">
          <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--ui-focus)_12%,transparent)] text-[var(--ui-focus)] flex items-center justify-center mx-auto shadow-xs">
            <Network size={24} />
          </div>
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-[var(--text-primary)] m-0">Character Relationship Web</h4>
            <p className="text-xs text-[var(--text-tertiary)] leading-relaxed m-0">
              Links show names that appear close together in a passage. Select a link to read the evidence. Relationship labels are estimates.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 text-xs font-mono text-[var(--text-secondary)] font-medium">
            <span className="px-2 py-0.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--ui-border)]">
              {characters.length} characters
            </span>
            <span>•</span>
            <span className="px-2 py-0.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--ui-border)]">
              {current.edges.length} connections
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIsGraphFullscreen(true)}
            className="w-full py-2.5 px-4 rounded-xl bg-[var(--ui-focus)] text-white text-xs font-bold flex items-center justify-center gap-2 hover:opacity-90 active:scale-98 transition-all cursor-pointer shadow-sm"
          >
            <Maximize2 size={14} />
            <span>Open Fullscreen Relationship Web</span>
          </button>
        </div>
      )}

      {/* Mode 2: Traditional Character Directory List */}
      {viewMode === 'list' && (
        <>
          {/* Search Input */}
          <div className="premium-search-input-container !mb-1">
            <Search className="premium-search-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${characters.length} characters...`}
              className="premium-search-input"
            />
          </div>

          {restorable.length > 0 && (
            <details className="text-xs text-[var(--text-secondary)]">
              <summary className="cursor-pointer py-2">Hidden in this book ({restorable.length})</summary>
              {restorable.map(({ name }) => (
                <button key={name} type="button" onClick={() => changeVisibility(name, false)}
                  className="flex w-full items-center justify-between gap-2 py-3 text-left">
                  {name}<span className="text-[var(--ui-focus)]">Restore</span>
                </button>
              ))}
            </details>
          )}

          {/* AI Recap Modal / Popover */}
          <AnimatePresence>
            {aiRecapResult && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                className="p-3 rounded-2xl bg-[color-mix(in_srgb,var(--ui-focus)_10%,var(--bg-elevated))] border border-[var(--ui-focus)] shadow-lg space-y-2"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ui-focus)]">
                    <Sparkles size={13} />
                    <span>Recall: {aiRecapResult.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAiRecapResult(null)}
                    className="text-[11px] font-semibold text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-primary)] font-serif italic">
                  {aiRecapResult.text}
                </p>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Character List */}
          {!isLoading && filteredCharacters.length === 0 ? (
            <div className="text-center py-10 space-y-2">
              <Users size={32} className="mx-auto text-[var(--text-tertiary)] opacity-40" />
              <p className="text-xs text-[var(--text-tertiary)]">
                {searchQuery ? `No characters matched "${searchQuery}".` : 'No characters found through this chapter yet.'}
              </p>
            </div>
          ) : (
            <motion.div
              variants={directoryCardsContainerVariants}
              initial="hidden"
              animate="visible"
              className="grid grid-cols-1 gap-2.5 pb-4"
            >
              {filteredCharacters.map((char) => (
                <CharacterItem
                  online={online}
                  key={char.name}
                  char={char}
                  bookTitle={bookTitle}
                  aiEnabled={aiEnabled}
                  aiRecapLoading={aiRecapLoading === char.name}
                  onAIRecap={handleAIRecap}
                  onNavigateToFirstMention={onNavigateToFirstMention}
                  onOpenDetail={(c, p) => setSelectedDetail({ char: c, portrait: p })}
                />
              ))}
            </motion.div>
          )}
        </>
      )}

      {/* Character Detail Modal (Full Picture & Description) */}
      <AnimatePresence>
        {selectedDetail && (
          <CharacterDetailModal
            online={online}
            evidence={evidenceFor(selectedDetail.char.name)}
            onHide={() => changeVisibility(selectedDetail.char.name, true)}
            char={selectedDetail.char}
            portrait={selectedDetail.portrait}
            bookTitle={bookTitle}
            bookId={bookId}
            onClose={() => setSelectedDetail(null)}
            onNavigateToFirstMention={(chapIdx, charName, snippet) => {
              setIsGraphFullscreen(false);
              onNavigateToFirstMention(chapIdx, charName, snippet);
            }}
            aiEnabled={aiEnabled}
            onCharacterRemapped={() => refreshCorrections()}
          />
        )}
      </AnimatePresence>


      {/* Fullscreen Relationship Web Modal */}
      {isGraphFullscreen && !isLoading && typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          <motion.div
            key="graph-fullscreen"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            ref={(el) => {
              if (el) applyReaderThemeToElement(el, readerTheme);
            }}
            data-reader-theme={readerTheme}
            data-graph-fullscreen="true"
            style={{ ...themeVars, backgroundColor: 'var(--bg-primary)' }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="character-network-graph fixed inset-0 z-[999999] bg-[var(--bg-primary)] text-[var(--text-primary)] flex flex-col w-screen h-screen overflow-hidden font-sans"
          >
            <CharacterNetworkGraph
              online={online}
              networkData={current}
              currentChapterIndex={currentChapterIndex}
              totalChapters={currentChapterIndex + 1}
              bookTitle={bookTitle}
              isFullscreen={true}
              onOpenCharacterDetail={(char, portrait) => setSelectedDetail({ char, portrait })}
              onNavigateToChapter={(chapIdx, charName, snippet) => {
                setIsGraphFullscreen(false);
                onNavigateToFirstMention(chapIdx, charName || '', snippet);
              }}
              onToggleFullscreen={() => setIsGraphFullscreen(false)}
            />
          </motion.div>
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
}

