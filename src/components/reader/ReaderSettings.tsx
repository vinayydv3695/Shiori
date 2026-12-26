import { SavedReadingProfiles } from './SavedReadingProfiles';
import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useDragControls } from 'framer-motion';
import { useIsMobile } from '@/hooks/useIsMobile';
import { Sun, Moon, ChevronsDown } from 'lucide-react';
import { readingProfiles, useReadingSettings, type ReaderTheme, applyReaderThemeToElement } from '@/store/premiumReaderStore';
import { Settings, Columns, ChevronDown, ChevronUp } from '@/components/icons';
import { ReaderTooltip } from './ReaderTooltip';
import { READING_FONTS, normalizeLegacyFontPreference } from '@/lib/readingFonts';
import { isAndroid } from '@/lib/tauri';
import { getReaderCapabilities } from './readerCapabilities';

export type ReaderFormat = 'epub' | 'pdf' | 'mobi' | 'azw' | 'azw3' | 'manga' | 'fb2' | 'docx' | 'html' | 'htm' | 'txt' | 'md' | 'markdown';

interface ReaderSettingsProps {
  /** Current book format — controls which settings are visible */
  format?: ReaderFormat;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}

const PortalWrapper = ({ children, usePortal }: { children: React.ReactNode, usePortal: boolean }) => {
  if (!usePortal) return <>{children}</>;
  return createPortal(children, document.body);
};

export function ReaderSettings({
  format = 'epub',
  isOpen: controlledIsOpen,
  onOpenChange,
  hideTrigger = false,
}: ReaderSettingsProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const isControlled = controlledIsOpen !== undefined;
  const isOpen = isControlled ? controlledIsOpen : internalIsOpen;
  const setIsOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const nextVal = typeof next === 'function' ? next(isOpen) : next;
    if (!isControlled) {
      setInternalIsOpen(nextVal);
    }
    onOpenChange?.(nextVal);
  };
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const isMobile = useIsMobile();
  const dragControls = useDragControls();
  const [showAdvanced, setShowAdvanced] = useState(!isMobile);

  useEffect(() => {
    setShowAdvanced(!isMobile);
  }, [isMobile]);

  const settings = useReadingSettings();
  const {
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    paragraphSpacing,
    letterSpacing,
    backgroundColor,
    textColor,
    margin,
    brightness,
    width,
    twoPageView,
    pageFlipEnabled,
    pageFlipSpeed,
    animationStyle,
    paperTextureIntensity,
    uiScale,
    marginaliaEnabled,
    setMarginaliaEnabled,
    deckledEdgesEnabled,
    collectorFrame,
    focusVignette,
    rhythmBeads,
    setDeckledEdgesEnabled,
    setCollectorFrame,
    setFocusVignette,
    setRhythmBeads,
    textAlign, hyphenate,
    setTheme,
    setFontFamily,
    setFontSize,
    setLineHeight,
    setParagraphSpacing,
    setLetterSpacing,
    setBackgroundColor,
    setTextColor,
    setMargin,
    setBrightness,
    setWidth,
    toggleTwoPageView,
    setPageFlipEnabled,
    setPageFlipSpeed,
    setAnimationStyle,
    setPaperTextureIntensity,
    setUiScale,
    setTextAlign,
    continuousFlow,
    setContinuousFlow,
    isPaginated,
    setIsPaginated,
    keepScreenOn,
    setKeepScreenOn,
    applyReadingProfile,
  } = settings;

  useEffect(() => {
    if (panelRef.current) {
      applyReaderThemeToElement(panelRef.current, theme);
    }
  }, [theme, isOpen, isMobile]);

  // Capability-driven settings per format (see readerCapabilities.ts):
  //   epub  → typography + layout + page transitions
  //   pdf   → typography (text layer) + pdfZoom (width controls)
  //   text formats (mobi/azw/azw3/docx/fb2/txt/html/htm/md) → typography + layout
  //   manga → no typography settings
  const caps = getReaderCapabilities(format);
  const showTypography = caps.typography;
  const showLayout = caps.layout;
  const showPageTransition = caps.pageTransition;
  const showWidthControls = caps.typography || caps.pdfZoom;
  const showSpacingControls = caps.typography || caps.pdfZoom;
  // Letter/paragraph spacing + font family apply to HTML text formats.
  // PDF gets font family/size/line-height via the text layer (see PdfReader).
  const isTextFormat = caps.typography && format !== 'pdf';
  const showFontFamily = caps.typography;
  const isPdf = format === 'pdf';

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        (!buttonRef.current || !buttonRef.current.contains(e.target as Node))
      ) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        setIsOpen(false);
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen]);

  const normalizedFontFamily = normalizeLegacyFontPreference(fontFamily);

  const letterSpacingOptions = [
    { id: 'tight', label: 'Tight' },
    { id: 'normal', label: 'Normal' },
    { id: 'relaxed', label: 'Relax' },
    { id: 'wide', label: 'Wide' },
  ];

  const paragraphSpacingOptions = [
    { id: '0.5em', label: 'Small' },
    { id: '1em', label: 'Medium' },
    { id: '1.5em', label: 'Large' },
    { id: '2em', label: 'Extra' },
  ];

  const widthOptions: Array<{ id: 'narrow' | 'medium' | 'wide' | 'full'; label: string; chars: string }> = [
    { id: 'narrow', label: 'Narrow', chars: '720px' },
    { id: 'medium', label: 'Medium', chars: '960px' },
    { id: 'wide', label: 'Wide', chars: '1280px' },
    { id: 'full', label: 'Full', chars: '100%' },
  ];

  return (
    <div className={`premium-settings-container ${hideTrigger ? '!hidden' : ''}`}>
      {!hideTrigger && (
        <ReaderTooltip content="Appearance & Layout (Aa)">
          <button
            ref={buttonRef}
            onClick={() => setIsOpen(!isOpen)}
            className={`premium-control-button ${isOpen ? 'premium-control-button--active' : ''}`}
            aria-label="Appearance & Layout"
          >
            <span className="font-serif font-bold text-[13px] tracking-tight leading-none select-none text-current">
              Aa
            </span>
          </button>
        </ReaderTooltip>
      )}

      <PortalWrapper usePortal={isMobile}>
        <AnimatePresence>
          {isOpen && (
            <>
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="md:hidden fixed inset-0 bg-black/40 z-[105]" 
                onClick={() => setIsOpen(false)} 
              />
              <motion.div 
                ref={panelRef}
                drag={isMobile ? "y" : false}
                dragControls={dragControls}
                dragListener={false}
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.6 }}
                onDragEnd={(_, info) => {
                  if (info.offset.y > 60 || info.velocity.y > 250) {
                    setIsOpen(false);
                  }
                }}
                initial={isMobile ? { y: '100%' } : { opacity: 0, scale: 0.94, y: -10 }}
                animate={isMobile ? { y: 0 } : { opacity: 1, scale: 1, y: 0 }}
                exit={isMobile ? { y: '100%' } : { opacity: 0, scale: 0.94, y: -10 }}
                transition={{ type: 'spring', damping: 26, stiffness: 320 }}
                className="premium-settings-panel z-[110] no-scrollbar"
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
              >
                {isMobile && (
                  <div 
                    className="w-full flex justify-center pb-3 pt-1 cursor-grab active:cursor-grabbing touch-none select-none"
                    onPointerDown={(e) => dragControls.start(e)}
                    onClick={() => setIsOpen(false)}
                  >
                    <div className="w-12 h-1.5 bg-[var(--text-tertiary)] opacity-40 hover:opacity-70 transition-opacity rounded-full pointer-events-none" />
                  </div>
                )}

                <div className="premium-settings-section">
                  <div className="premium-settings-label">Reading Profiles</div>
                  <div className="reader-presets" role="group" aria-label="Reading profiles">
                    {([
                      { id: 'day-study', label: 'Daylight', Icon: Sun },
                      { id: 'night-focus', label: 'Night OLED', Icon: Moon },
                      { id: 'speed-scroll', label: 'Speed Scroll', Icon: ChevronsDown },
                    ] as const).map(({ id, label, Icon }) => (
                      <button key={id} type="button" onClick={() => applyReadingProfile(id)}
                        aria-pressed={Object.entries(readingProfiles[id]).every(([key, value]) =>
                          settings[key as keyof typeof settings] === value)}>
                        <Icon size={18} aria-hidden />
                        {label}
                      </button>
                    ))}
                  </div>
                  {showTypography && <SavedReadingProfiles />}
                </div>

                <div className="premium-settings-section">
            <label className="premium-settings-label">View Mode</label>
            <div className="premium-settings-width-grid">
              {[
                {
                  id: 'light' as ReaderTheme,
                  label: 'Light',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="5" />
                      <line x1="12" y1="1" x2="12" y2="3" />
                      <line x1="12" y1="21" x2="12" y2="23" />
                      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                      <line x1="1" y1="12" x2="3" y2="12" />
                      <line x1="21" y1="12" x2="23" y2="12" />
                      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                    </svg>
                  ),
                },
                {
                  id: 'black' as ReaderTheme,
                  label: 'Black',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  ),
                },
                {
                  id: 'paper' as ReaderTheme,
                  label: 'Paper',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <polyline points="14 2 14 8 20 8" />
                    </svg>
                  ),
                },
                {
                  id: 'paper-dark' as ReaderTheme,
                  label: 'Paper Dark',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                    </svg>
                  ),
                },
                {
                  id: 'sepia' as ReaderTheme,
                  label: 'Sepia',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="12" />
                      <line x1="12" y1="16" x2="12.01" y2="16" />
                    </svg>
                  ),
                },
                {
                  id: 'dark' as ReaderTheme,
                  label: 'Dark',
                  icon: (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                    </svg>
                  ),
                },
              ].map((opt) => (
                <button
                  key={opt.id}
                  onClick={() => setTheme(opt.id)}
                  className={`premium-settings-width-option ${theme === opt.id ? 'premium-settings-width-option--active' : ''}`}
                >
                  {opt.icon}
                  <span className="premium-settings-option-label">{opt.label}</span>
                </button>
              ))}
            </div>
          </div>


          {showTypography && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">
                Font Size
                <span className="premium-settings-value">{fontSize}px</span>
              </label>
              <div className="premium-settings-slider-container">
                <button
                  onClick={() => setFontSize(fontSize - 1)}
                  className="premium-settings-slider-button"
                  disabled={fontSize <= 12}
                >
                  <ChevronDown className="premium-settings-slider-icon" />
                </button>
                <input
                  type="range"
                  min="12"
                  max="48"
                  value={fontSize}
                  onChange={(e) => setFontSize(Number(e.target.value))}
                  className="premium-settings-slider"
                />
                <button
                  onClick={() => setFontSize(fontSize + 1)}
                  className="premium-settings-slider-button"
                  disabled={fontSize >= 48}
                >
                  <ChevronUp className="premium-settings-slider-icon" />
                </button>
              </div>
            </div>
          )}

          {showTypography && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">
                Line Height
                <span className="premium-settings-value">{lineHeight.toFixed(1)}</span>
              </label>
              <div className="premium-settings-slider-container">
                <button
                  onClick={() => setLineHeight(Math.max(1.2, lineHeight - 0.1))}
                  className="premium-settings-slider-button"
                  disabled={lineHeight <= 1.2}
                >
                  <ChevronDown className="premium-settings-slider-icon" />
                </button>
                <input
                  type="range"
                  min="1.2"
                  max="2.0"
                  step="0.1"
                  value={lineHeight}
                  onChange={(e) => setLineHeight(Number(e.target.value))}
                  className="premium-settings-slider"
                />
                <button
                  onClick={() => setLineHeight(Math.min(2.0, lineHeight + 0.1))}
                  className="premium-settings-slider-button"
                  disabled={lineHeight >= 2.0}
                >
                  <ChevronUp className="premium-settings-slider-icon" />
                </button>
              </div>
            </div>
          )}

          {showLayout && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Reading Mode</label>
              <div className="premium-settings-segment-group">
                <button
                  type="button"
                  onClick={() => setIsPaginated(false)}
                  className={`premium-settings-segment-button ${!isPaginated && !continuousFlow ? 'premium-settings-segment-button--active' : ''}`}
                >
                  Scroll
                </button>
                <button
                  type="button"
                  onClick={() => setIsPaginated(true)}
                  className={`premium-settings-segment-button ${isPaginated ? 'premium-settings-segment-button--active' : ''}`}
                >
                  Paginated
                </button>
                <button
                  type="button"
                  onClick={() => setContinuousFlow(true)}
                  className={`premium-settings-segment-button ${continuousFlow && !isPaginated ? 'premium-settings-segment-button--active' : ''}`}
                >
                  Continuous
                </button>
              </div>
            </div>
          )}

          {isAndroid && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Reading</label>
              <button
                onClick={() => setKeepScreenOn(!keepScreenOn)}
                className={`premium-settings-toggle ${keepScreenOn ? 'premium-settings-toggle--active' : ''}`}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
                </svg>
                <span>Keep Screen On</span>
              </button>
            </div>
          )}

          <div className="premium-settings-section">
            <button
              type="button"
              onClick={() => setShowAdvanced((prev) => !prev)}
              className="premium-settings-toggle w-full justify-between"
              aria-expanded={showAdvanced}
            >
              <span>More Typography &amp; Effects</span>
              {showAdvanced ? (
                <ChevronUp className="premium-settings-icon" />
              ) : (
                <ChevronDown className="premium-settings-icon" />
              )}
            </button>
          </div>

          {showAdvanced && (
            <>
          {showSpacingControls && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">
                Margin
                <span className="premium-settings-value">{margin}px</span>
              </label>
              <div className="premium-settings-slider-container">
                <input
                  type="range"
                  min="0"
                  max="80"
                  step="4"
                  value={margin}
                  onChange={(e) => setMargin(Number(e.target.value))}
                  className="premium-settings-slider"
                />
              </div>
            </div>
          )}

          {isTextFormat && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Letter Spacing</label>
              <div className="premium-settings-segment-group">
                {letterSpacingOptions.map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setLetterSpacing(opt.id)}
                    className={`premium-settings-segment-button ${letterSpacing === opt.id ? 'premium-settings-segment-button--active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {isTextFormat && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Paragraph Spacing</label>
              <div className="premium-settings-segment-group">
                {paragraphSpacingOptions.map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setParagraphSpacing(opt.id)}
                    className={`premium-settings-segment-button ${paragraphSpacing === opt.id ? 'premium-settings-segment-button--active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {showWidthControls && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Reading Width</label>
              <div className="premium-settings-segment-group">
                {widthOptions.map((option) => (
                  <ReaderTooltip key={option.id} content={option.chars} side="top">
                    <button
                      onClick={() => setWidth(option.id)}
                      aria-label={`${option.label} (${option.chars})`}
                      className={`premium-settings-segment-button ${width === option.id ? 'premium-settings-segment-button--active' : ''}`}
                    >
                      {option.label}
                    </button>
                  </ReaderTooltip>
                ))}
              </div>
            </div>
          )}

          {(isTextFormat || isPdf) && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">
                Brightness
                <span className="premium-settings-value">{Math.round(brightness * 100)}%</span>
              </label>
              <div className="premium-settings-slider-container">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="premium-settings-slider-icon">
                  <circle cx="12" cy="12" r="4"/>
                  <path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>
                </svg>
                <input
                  type="range"
                  min="0.5"
                  max="1.5"
                  step="0.05"
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                  className="premium-settings-slider"
                />
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="premium-settings-slider-icon">
                  <circle cx="12" cy="12" r="5"/>
                  <path d="M12 1v2"/><path d="M12 21v2"/><path d="M4.22 4.22l1.42 1.42"/><path d="M18.36 18.36l1.42 1.42"/><path d="M1 12h2"/><path d="M21 12h2"/><path d="M4.22 19.78l1.42-1.42"/><path d="M18.36 5.64l1.42-1.42"/>
                </svg>
              </div>
            </div>
          )}

          {showFontFamily && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Font Family</label>
              <div className="premium-settings-font-grid">
                {READING_FONTS.map((font) => (
                  <button
                    key={font.id}
                    onClick={() => setFontFamily(font.id)}
                    className={`premium-settings-font-option ${normalizedFontFamily === font.id ? 'premium-settings-font-option--active' : ''}`}
                    style={{ fontFamily: font.previewFamily }}
                  >
                    {font.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {showTypography && (
            <div className="premium-settings-section">
              <label className="flex items-center justify-between gap-2 py-3 text-xs">
                Automatic hyphenation
                <input type="checkbox" checked={hyphenate} onChange={e => useReadingSettings.setState({hyphenate:e.target.checked})}/>
              </label>
              <label className="premium-settings-label">Text Alignment</label>
              <div className="premium-settings-segment-group">
                {([
                  {
                    id: 'left' as const,
                    label: 'Left',
                    icon: (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="17" y1="10" x2="3" y2="10" />
                        <line x1="21" y1="6" x2="3" y2="6" />
                        <line x1="21" y1="14" x2="3" y2="14" />
                        <line x1="17" y1="18" x2="3" y2="18" />
                      </svg>
                    ),
                  },
                  {
                    id: 'justify' as const,
                    label: 'Justify',
                    icon: (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="21" y1="10" x2="3" y2="10" />
                        <line x1="21" y1="6" x2="3" y2="6" />
                        <line x1="21" y1="14" x2="3" y2="14" />
                        <line x1="21" y1="18" x2="3" y2="18" />
                      </svg>
                    ),
                  },
                ]).map((opt) => (
                  <button
                    key={opt.id}
                    onClick={() => setTextAlign(opt.id)}
                    className={`premium-settings-segment-button ${textAlign === opt.id ? 'premium-settings-segment-button--active' : ''}`}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Layout Mode (Continuous Flow) is now controlled via Reading Mode above */}

          {showPageTransition && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Page Transition</label>
              <button
                aria-pressed={pageFlipEnabled}
                onClick={() => setPageFlipEnabled(!pageFlipEnabled)}
                className={`premium-settings-toggle ${pageFlipEnabled ? 'premium-settings-toggle--active' : ''}`}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
                  <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                </svg>
                <span>Enable Page Transition</span>
              </button>
              {continuousFlow && (
                <p className="mt-2 text-xs text-[var(--text-secondary)]">
                  Continuous scrolling pauses transitions. Choose Paper to switch to paginated reading.
                </p>
              )}
              <div className="premium-settings-segment-group" style={{ marginTop: 8 }}>
                {([
                  { id: 'slide' as const, label: 'Slide' },
                  { id: 'fade' as const, label: 'Fade' },
                  { id: 'curl' as const, label: 'Paper' },
                  { id: 'none' as const, label: 'Instant' },
                ]).map((opt) => (
                  <button
                    key={opt.id}
                    aria-pressed={pageFlipEnabled && !continuousFlow && animationStyle === opt.id}
                    onClick={() => setAnimationStyle(opt.id)}
                    className={`premium-settings-segment-button ${pageFlipEnabled && !continuousFlow && animationStyle === opt.id ? 'premium-settings-segment-button--active' : ''}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {pageFlipEnabled && !continuousFlow && animationStyle === 'curl' && (
                <p className="mt-2 text-xs text-[var(--text-secondary)]">
                  {window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
                    ? 'System reduced motion is on. Pages turn instantly.'
                    : 'Turn pages with the left and right arrows or by tapping the edges.'}
                </p>
              )}
              {pageFlipEnabled && !continuousFlow && animationStyle !== 'none' && (
                <div className="premium-settings-slider-container" style={{ marginTop: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>Speed</span>
                  <input
                    type="range"
                    min="100"
                    max="800"
                    step="50"
                    value={pageFlipSpeed}
                    onChange={(e) => setPageFlipSpeed(Number(e.target.value))}
                    className="premium-settings-slider"
                  />
                  <span style={{ fontSize: 12, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>{pageFlipSpeed}ms</span>
                </div>
              )}
            </div>
          )}

          {(theme === 'paper' || theme === 'paper-dark') && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">
                Texture Intensity
                <span className="premium-settings-value">{(paperTextureIntensity * 100).toFixed(0)}%</span>
              </label>
              <div className="premium-settings-slider-container">
                <input
                  type="range"
                  min="0"
                  max="0.20"
                  step="0.01"
                  value={paperTextureIntensity}
                  onChange={(e) => setPaperTextureIntensity(Number(e.target.value))}
                  className="premium-settings-slider"
                />
              </div>
            </div>
          )}

          {format === 'epub' && !isAndroid && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Marginalia</label>
              <button
                type="button"
                onClick={() => setMarginaliaEnabled(!marginaliaEnabled)}
                className={`premium-settings-toggle ${marginaliaEnabled ? 'premium-settings-toggle--active' : ''}`}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                <span>Wide-Margin Notes (Scriptorium)</span>
              </button>
            </div>
          )}

          {!isAndroid && (
            <div className="premium-settings-section">
              <label className="premium-settings-label">Borders & Canvas (Desktop)</label>

              {/* 1. 3D Deckled Page Stack (Off by default) */}
              <button
                type="button"
                onClick={() => setDeckledEdgesEnabled(!deckledEdgesEnabled)}
                className={`premium-settings-toggle ${deckledEdgesEnabled ? 'premium-settings-toggle--active' : ''}`}
                style={{ marginBottom: 8 }}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                  <line x1="8" y1="6" x2="16" y2="6" />
                  <line x1="8" y1="10" x2="14" y2="10" />
                </svg>
                <span>3D Deckled Page Stack (Depth)</span>
              </button>

              {/* 2. Collector's Folio Frame (Off by default) */}
              <div style={{ marginTop: 6, marginBottom: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)', display: 'block', marginBottom: 4 }}>
                  Collector's Folio Frame
                </span>
                <div className="premium-settings-segment-group">
                  {([
                    { id: 'none' as const, label: 'None' },
                    { id: 'victorian' as const, label: 'Victorian' },
                    { id: 'deboss' as const, label: 'Deboss' },
                    { id: 'minimal' as const, label: 'Minimal' },
                  ]).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCollectorFrame(opt.id)}
                      className={`premium-settings-segment-button ${collectorFrame === opt.id ? 'premium-settings-segment-button--active' : ''}`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* 3. Ambient Focus Vignette (Off by default) */}
              <button
                type="button"
                onClick={() => setFocusVignette(!focusVignette)}
                className={`premium-settings-toggle ${focusVignette ? 'premium-settings-toggle--active' : ''}`}
                style={{ marginBottom: 8 }}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="4" />
                  <line x1="12" y1="2" x2="12" y2="4" />
                  <line x1="12" y1="20" x2="12" y2="22" />
                  <line x1="2" y1="12" x2="4" y2="12" />
                  <line x1="20" y1="12" x2="22" y2="12" />
                </svg>
                <span>Ambient Focus Vignette (Comfort)</span>
              </button>

              {/* 4. Margin Rhythm Beads (Off by default) */}
              <button
                type="button"
                onClick={() => setRhythmBeads(!rhythmBeads)}
                className={`premium-settings-toggle ${rhythmBeads ? 'premium-settings-toggle--active' : ''}`}
              >
                <svg className="premium-settings-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="5" r="2" />
                  <circle cx="12" cy="12" r="2" />
                  <circle cx="12" cy="19" r="2" />
                  <line x1="12" y1="7" x2="12" y2="10" />
                  <line x1="12" y1="14" x2="12" y2="17" />
                </svg>
                <span>Margin Rhythm Beads (Chapter Spine)</span>
              </button>
            </div>
          )}

          <div className="premium-settings-section">
            <label className="premium-settings-label">
              UI Scale
              <span className="premium-settings-value">{uiScale.toFixed(1)}x</span>
            </label>
            <div className="premium-settings-slider-container">
              <input
                type="range"
                min="0.8"
                max="1.4"
                step="0.05"
                value={uiScale}
                onChange={(e) => setUiScale(Number(e.target.value))}
                className="premium-settings-slider"
              />
            </div>
          </div>
            </>
          )}
        </motion.div>
        </>
        )}
      </AnimatePresence>
      </PortalWrapper>
    </div>
  );
}
