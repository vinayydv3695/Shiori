import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { normalizeLegacyFontPreference, resolveReadingFontCss } from '@/lib/readingFonts';

// ═══════════════════════════════════════════════════════════
// PREMIUM READER STATE MANAGEMENT
// Separated into UI, Settings, and Content for optimal performance
// ═══════════════════════════════════════════════════════════

// ────────────────────────────────────────────────────────────
// UI STATE (fast-changing, not persisted)
// ────────────────────────────────────────────────────────────
interface UIState {
  isTopBarVisible: boolean;
  isTopBarShortcutOnly: boolean;
  isSidebarOpen: boolean;
  isSidebarDocked: boolean;
  sidebarTab: 'toc' | 'highlights' | 'notes' | 'bookmarks' | 'search' | 'characters' | 'ai';
  isFocusMode: boolean;
  isQuickFindOpen: boolean;
  isQuickSettingsOpen: boolean;
  scrollProgress: number; // 0-100
  lastMouseMovement: number;
  pendingAnnotationId: number | null; // Set to scroll-to a specific annotation after DOM render
  pendingSearchQuery: string | null;

  // Actions
  setTopBarVisible: (visible: boolean) => void;
  setTopBarShortcutOnly: (enabled: boolean) => void;
  toggleSidebar: (tab?: 'toc' | 'highlights' | 'notes' | 'bookmarks' | 'search' | 'characters' | 'ai') => void;
  closeSidebar: () => void;
  setSidebarTab: (tab: 'toc' | 'highlights' | 'notes' | 'bookmarks' | 'search' | 'characters' | 'ai') => void;
  toggleSidebarDocked: () => void;
  setSidebarDocked: (docked: boolean) => void;
  toggleFocusMode: () => void;
  setQuickFindOpen: (open: boolean) => void;
  setQuickSettingsOpen: (open: boolean) => void;
  setScrollProgress: (progress: number) => void;
  updateMouseMovement: () => void;
  setPendingAnnotationId: (id: number | null) => void;
  setPendingSearchQuery: (query: string | null) => void;
}

export const useReaderUIStore = create<UIState>((set) => ({
  isTopBarVisible: false,
  isTopBarShortcutOnly: true,
  isSidebarOpen: false,
  isSidebarDocked: false,
  sidebarTab: 'toc',
  isFocusMode: false,
  isQuickFindOpen: false,
  isQuickSettingsOpen: false,
  scrollProgress: 0,
  lastMouseMovement: Date.now(),
  pendingAnnotationId: null,
  pendingSearchQuery: null,

  setTopBarVisible: (visible) => set({ isTopBarVisible: visible }),
  setTopBarShortcutOnly: (enabled) => set({ isTopBarShortcutOnly: enabled }),

  toggleSidebar: (tab) => set((state) => {
    if (state.isSidebarOpen && tab === state.sidebarTab) {
      return { isSidebarOpen: false };
    }
    return {
      isSidebarOpen: true,
      sidebarTab: tab || state.sidebarTab,
    };
  }),

  closeSidebar: () => set({ isSidebarOpen: false }),

  setSidebarTab: (tab) => set({ sidebarTab: tab, isSidebarOpen: true }),

  toggleSidebarDocked: () => set((state) => ({ isSidebarDocked: !state.isSidebarDocked })),

  setSidebarDocked: (docked) => set({ isSidebarDocked: docked }),

  toggleFocusMode: () => set((state) => ({ isFocusMode: !state.isFocusMode })),

  setQuickFindOpen: (open) => set({ isQuickFindOpen: open }),

  setQuickSettingsOpen: (open) => set({ isQuickSettingsOpen: open }),

  setScrollProgress: (progress) => set({ scrollProgress: progress }),

  updateMouseMovement: () => set({ lastMouseMovement: Date.now() }),

  setPendingAnnotationId: (id) => set({ pendingAnnotationId: id }),

  setPendingSearchQuery: (query) => set({ pendingSearchQuery: query }),
}));

// ────────────────────────────────────────────────────────────
// READING SETTINGS STATE (persisted to localStorage)
// ────────────────────────────────────────────────────────────
export type ReaderTheme = 'light' | 'black' | 'paper' | 'paper-dark' | 'sepia' | 'dark';
export type CollectorFrameStyle = 'none' | 'victorian' | 'deboss' | 'minimal';
export type ReadingProfile = 'day-study' | 'night-focus' | 'speed-scroll';

interface ReadingSettings {
  // Theme
  theme: ReaderTheme;

  // Typography
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: string;
  letterSpacing: string;
  textAlign: 'left' | 'justify';
  hyphenate: boolean;

  // Colors (Koodo-style custom bg/text)
  backgroundColor: string; // hex color or 'default' (uses theme color)
  textColor: string; // hex color or 'default' (uses theme color)

  // Layout
  width: 'narrow' | 'medium' | 'wide' | 'full';
  margin: number; // 0-80px content margin
  twoPageView: boolean;

  // Brightness
  brightness: number; // 0.5-1.5

  // Layout Mode
  isPaginated: boolean;
  continuousFlow: boolean;

  // Device
  keepScreenOn: boolean; // Android: FLAG_KEEP_SCREEN_ON while reading

  // Page Transition Animation (Chapter-level or page-level)
  pageFlipEnabled: boolean;
  pageFlipSpeed: number; // ms (100-800)
  animationStyle: 'slide' | 'fade' | 'curl' | 'none';

  // Paper Texture
  paperTextureIntensity: number; // 0.0-0.20

  // Adaptive Layout
  uiScale: number; // 0.8-1.4

  // Physical Marginalia Mode (Wide-Margin Scriptorium)
  marginaliaEnabled: boolean;

  // Desktop Canvas & Border Innovations (Off by default)
  deckledEdgesEnabled: boolean;
  collectorFrame: CollectorFrameStyle;
  focusVignette: boolean;
  rhythmBeads: boolean;

  // Actions
  setTheme: (theme: ReaderTheme) => void;
  toggleTheme: () => void;
  setFontFamily: (family: string) => void;
  setFontSize: (size: number) => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  setLineHeight: (height: number) => void;
  setParagraphSpacing: (spacing: string) => void;
  setLetterSpacing: (spacing: string) => void;
  setTextAlign: (align: 'left' | 'justify') => void;
  setBackgroundColor: (color: string) => void;
  setTextColor: (color: string) => void;
  setWidth: (width: 'narrow' | 'medium' | 'wide' | 'full') => void;
  setMargin: (margin: number) => void;
  cycleWidth: () => void;
  toggleTwoPageView: () => void;
  setIsPaginated: (paginated: boolean) => void;
  setContinuousFlow: (flow: boolean) => void;
  setKeepScreenOn: (enabled: boolean) => void;
  setBrightness: (brightness: number) => void;
  setPageFlipEnabled: (enabled: boolean) => void;
  setPageFlipSpeed: (speed: number) => void;
  setAnimationStyle: (style: 'slide' | 'fade' | 'curl' | 'none') => void;
  setPaperTextureIntensity: (intensity: number) => void;
  setUiScale: (scale: number) => void;
  setMarginaliaEnabled: (enabled: boolean) => void;
  toggleMarginalia: () => void;
  setDeckledEdgesEnabled: (enabled: boolean) => void;
  setCollectorFrame: (style: CollectorFrameStyle) => void;
  setFocusVignette: (enabled: boolean) => void;
  setRhythmBeads: (enabled: boolean) => void;
  applyReadingProfile: (profile: ReadingProfile) => void;
  resetToDefaults: () => void;
}

import { isAndroid } from '@/lib/tauri';

const defaultSettings = {
  theme: 'paper' as ReaderTheme,
  fontFamily: 'eb-garamond',
  fontSize: isAndroid ? 16 : 24,
  lineHeight: isAndroid ? 1.8 : 1.6,
  paragraphSpacing: isAndroid ? '2em' : '1em',
  letterSpacing: isAndroid ? 'wide' : 'normal',
  textAlign: 'justify' as const,
  hyphenate: true,
  backgroundColor: 'default',
  textColor: 'default',
  width: 'full' as const,
  margin: isAndroid ? 0 : 40,
  twoPageView: false,
  isPaginated: false,
  continuousFlow: false,
  keepScreenOn: true,
  brightness: 1.0,
  pageFlipEnabled: true,
  pageFlipSpeed: 300,
  animationStyle: 'slide' as const,
  paperTextureIntensity: isAndroid ? 0.11 : 0.08,
  uiScale: 1.0,
  marginaliaEnabled: false,
  deckledEdgesEnabled: false,
  collectorFrame: 'none' as CollectorFrameStyle,
  focusVignette: false,
  rhythmBeads: false,
};

const READER_THEMES: ReaderTheme[] = ['light', 'black', 'paper', 'paper-dark', 'sepia', 'dark'];
const WIDTH_OPTIONS: Array<ReadingSettings['width']> = ['narrow', 'medium', 'wide', 'full'];
const TEXT_ALIGN_OPTIONS: Array<ReadingSettings['textAlign']> = ['left', 'justify'];
const ANIMATION_STYLE_OPTIONS: Array<ReadingSettings['animationStyle']> = ['slide', 'fade', 'curl', 'none'];
const COLLECTOR_FRAME_OPTIONS: CollectorFrameStyle[] = ['none', 'victorian', 'deboss', 'minimal'];

const clampNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.max(min, Math.min(max, value));
};

const clampStringEnum = <T extends string>(value: unknown, fallback: T, allowed: readonly T[]): T => {
  if (typeof value !== 'string') return fallback;
  return allowed.includes(value as T) ? (value as T) : fallback;
};

export const normalizeReadingSettingsState = (raw: unknown): Omit<ReadingSettings, keyof {
  setTheme: 0;
  toggleTheme: 0;
  setFontFamily: 0;
  setFontSize: 0;
  increaseFontSize: 0;
  decreaseFontSize: 0;
  setLineHeight: 0;
  setParagraphSpacing: 0;
  setLetterSpacing: 0;
  setTextAlign: 0;
  setBackgroundColor: 0;
  setTextColor: 0;
  setWidth: 0;
  setMargin: 0;
  cycleWidth: 0;
  toggleTwoPageView: 0;
  setIsPaginated: 0;
  setContinuousFlow: 0;
  setBrightness: 0;
  setPageFlipEnabled: 0;
  setPageFlipSpeed: 0;
  setAnimationStyle: 0;
  setPaperTextureIntensity: 0;
  setUiScale: 0;
  setKeepScreenOn: 0;
  setMarginaliaEnabled: 0;
  toggleMarginalia: 0;
  setDeckledEdgesEnabled: 0;
  setCollectorFrame: 0;
  setFocusVignette: 0;
  setRhythmBeads: 0;
  applyReadingProfile: 0;
  resetToDefaults: 0;
}> => {
  const source = (raw && typeof raw === 'object') ? (raw as Partial<typeof defaultSettings>) : {};

  return {
    theme: clampStringEnum(source.theme, defaultSettings.theme, READER_THEMES),
    fontFamily: normalizeLegacyFontPreference(
      typeof source.fontFamily === 'string' ? source.fontFamily : defaultSettings.fontFamily
    ),
    fontSize: clampNumber(source.fontSize, defaultSettings.fontSize, 12, 48),
    lineHeight: clampNumber(source.lineHeight, defaultSettings.lineHeight, 1.2, 3),
    paragraphSpacing: typeof source.paragraphSpacing === 'string' ? source.paragraphSpacing : defaultSettings.paragraphSpacing,
    letterSpacing: typeof source.letterSpacing === 'string' ? source.letterSpacing : defaultSettings.letterSpacing,
    hyphenate: source.hyphenate !== false,
    textAlign: clampStringEnum(source.textAlign, defaultSettings.textAlign, TEXT_ALIGN_OPTIONS),
    backgroundColor: typeof source.backgroundColor === 'string' ? source.backgroundColor : defaultSettings.backgroundColor,
    textColor: typeof source.textColor === 'string' ? source.textColor : defaultSettings.textColor,
    width: clampStringEnum(source.width, defaultSettings.width, WIDTH_OPTIONS),
    margin: clampNumber(source.margin, defaultSettings.margin, 0, 80),
    twoPageView: source.twoPageView === true && !source.continuousFlow,
    isPaginated: typeof source.isPaginated === 'boolean' ? source.isPaginated : defaultSettings.isPaginated,
    continuousFlow: typeof source.continuousFlow === 'boolean' ? source.continuousFlow : defaultSettings.continuousFlow,
    keepScreenOn: typeof source.keepScreenOn === 'boolean' ? source.keepScreenOn : defaultSettings.keepScreenOn,
    brightness: clampNumber(source.brightness, defaultSettings.brightness, 0.5, 1.5),
    pageFlipEnabled: typeof source.pageFlipEnabled === 'boolean' ? source.pageFlipEnabled : defaultSettings.pageFlipEnabled,
    pageFlipSpeed: clampNumber(source.pageFlipSpeed, defaultSettings.pageFlipSpeed, 100, 800),
    animationStyle: clampStringEnum(source.animationStyle, defaultSettings.animationStyle, ANIMATION_STYLE_OPTIONS),
    paperTextureIntensity: clampNumber(source.paperTextureIntensity, defaultSettings.paperTextureIntensity, 0, 0.2),
    uiScale: clampNumber(source.uiScale, defaultSettings.uiScale, 0.8, 1.4),
    marginaliaEnabled: typeof source.marginaliaEnabled === 'boolean' ? source.marginaliaEnabled : defaultSettings.marginaliaEnabled,
    deckledEdgesEnabled: typeof source.deckledEdgesEnabled === 'boolean' ? source.deckledEdgesEnabled : defaultSettings.deckledEdgesEnabled,
    collectorFrame: clampStringEnum(source.collectorFrame, defaultSettings.collectorFrame, COLLECTOR_FRAME_OPTIONS),
    focusVignette: typeof source.focusVignette === 'boolean' ? source.focusVignette : defaultSettings.focusVignette,
    rhythmBeads: typeof source.rhythmBeads === 'boolean' ? source.rhythmBeads : defaultSettings.rhythmBeads,
  };
};

export const BG_COLOR_PRESETS = [
  { id: 'default', color: 'default', label: 'Theme' },
  { id: 'white', color: '#FFFFFF', label: 'White' },
  { id: 'cream', color: '#F5F0E8', label: 'Cream' },
  { id: 'green', color: '#E8F0E8', label: 'Green' },
  { id: 'blue', color: '#E8EEF5', label: 'Blue' },
  { id: 'pink', color: '#F5E8EE', label: 'Pink' },
];

export const TEXT_COLOR_PRESETS = [
  { id: 'default', color: 'default', label: 'Theme' },
  { id: 'black', color: '#1A1817', label: 'Black' },
  { id: 'dark-gray', color: '#333333', label: 'Dark Gray' },
  { id: 'brown', color: '#5C4F3D', label: 'Brown' },
  { id: 'dark-green', color: '#2D4A2D', label: 'Green' },
  { id: 'dark-blue', color: '#2D3A4A', label: 'Blue' },
  { id: 'light', color: '#E7E5E4', label: 'Light' },
];

export const useReadingSettings = create<ReadingSettings>()(
  persist(
    (set, get) => ({
      ...defaultSettings,

      setTheme: (theme) => {
        set({ theme });
        // Theme is now applied to the reader container element by the reader component
        // via applyReaderThemeToElement(), not globally on <html>.
        // Apply texture intensity for paper themes
        if (theme === 'paper' || theme === 'paper-dark') {
          applyTextureIntensityToDOM(get().paperTextureIntensity);
        }
      },

      toggleTheme: () => {
        const cycle: ReaderTheme[] = ['light', 'black', 'paper', 'paper-dark', 'sepia', 'dark'];
        const idx = cycle.indexOf(get().theme);
        const newTheme = cycle[(idx + 1) % cycle.length];
        get().setTheme(newTheme);
      },

      setFontFamily: (family) => {
        const normalized = normalizeLegacyFontPreference(family);
        set({ fontFamily: normalized });
        applyFontToDOM(normalized);
      },

      setFontSize: (size) => {
        const clamped = Math.max(12, Math.min(32, size));
        set({ fontSize: clamped });
        applyFontSizeToDOM(clamped);
      },

      increaseFontSize: () => {
        const current = get().fontSize;
        get().setFontSize(current + 1);
      },

      decreaseFontSize: () => {
        const current = get().fontSize;
        get().setFontSize(current - 1);
      },

      setLineHeight: (height) => {
        set({ lineHeight: height });
        applyLineHeightToDOM(height);
      },

      setParagraphSpacing: (spacing) => {
        set({ paragraphSpacing: spacing });
        applyParagraphSpacingToDOM(spacing);
      },

      setLetterSpacing: (spacing) => {
        set({ letterSpacing: spacing });
        applyLetterSpacingToDOM(spacing);
      },

      setTextAlign: (align) => {
        set({ textAlign: align });
        applyTextAlignToDOM(align);
      },

      setBackgroundColor: (color) => {
        set({ backgroundColor: color });
        applyBackgroundColorToDOM(color);
      },

      setTextColor: (color) => {
        set({ textColor: color });
        applyTextColorToDOM(color);
      },

      setWidth: (width) => set({ width }),

      setMargin: (margin) => {
        const clamped = Math.max(0, Math.min(80, margin));
        set({ margin: clamped });
        applyMarginToDOM(clamped);
      },

      cycleWidth: () => {
        const widths: Array<'narrow' | 'medium' | 'wide' | 'full'> = ['narrow', 'medium', 'wide', 'full'];
        const current = get().width;
        const currentIndex = widths.indexOf(current);
        const nextIndex = (currentIndex + 1) % widths.length;
        set({ width: widths[nextIndex] });
      },

      toggleTwoPageView: () => set((state) => ({
        twoPageView: !state.twoPageView,
        continuousFlow: !state.twoPageView ? false : state.continuousFlow,
      })),

      setIsPaginated: (paginated) => {
        if (paginated) {
          set({ isPaginated: true, continuousFlow: false, pageFlipEnabled: true });
        } else {
          set({ isPaginated: false, pageFlipEnabled: false });
        }
      },

      setContinuousFlow: (flow) => {
        if (flow) {
          set({ continuousFlow: true, isPaginated: false, twoPageView: false, pageFlipEnabled: false });
        } else {
          set({ continuousFlow: false });
        }
      },

      setKeepScreenOn: (enabled) => set({ keepScreenOn: enabled }),

      setBrightness: (brightness) => {
        const clamped = Math.max(0.5, Math.min(1.5, brightness));
        set({ brightness: clamped });
        applyBrightnessToDOM(clamped);
      },

      setPageFlipEnabled: (enabled) => set({ pageFlipEnabled: enabled }),

      setPageFlipSpeed: (speed) => set({ pageFlipSpeed: Math.max(100, Math.min(800, speed)) }),

      setAnimationStyle: (style) => set({ animationStyle: style }),

      setPaperTextureIntensity: (intensity) => {
        const clamped = Math.max(0, Math.min(0.20, intensity));
        set({ paperTextureIntensity: clamped });
        applyTextureIntensityToDOM(clamped);
      },

      setUiScale: (scale) => {
        const clamped = Math.max(0.8, Math.min(1.4, scale));
        set({ uiScale: clamped });
        applyUiScaleToDOM(clamped);
      },

      setMarginaliaEnabled: (enabled) => set({ marginaliaEnabled: enabled }),

      toggleMarginalia: () => set((state) => ({ marginaliaEnabled: !state.marginaliaEnabled })),

      setDeckledEdgesEnabled: (enabled) => set({ deckledEdgesEnabled: enabled }),

      setCollectorFrame: (style) => set({ collectorFrame: style }),

      setFocusVignette: (enabled) => set({ focusVignette: enabled }),

      setRhythmBeads: (enabled) => set({ rhythmBeads: enabled }),

      applyReadingProfile: (profile) => {
        if (profile === 'day-study') {
          set({
            theme: 'light',
            backgroundColor: 'default',
            textColor: 'default',
            width: 'narrow',
            continuousFlow: false,
            isPaginated: false,
            twoPageView: false,
            marginaliaEnabled: !isAndroid,
            focusVignette: false,
            brightness: 1.0,
          });
          applyBrightnessToDOM(1.0);
        } else if (profile === 'night-focus') {
          set({
            theme: 'black',
            backgroundColor: 'default',
            textColor: 'default',
            width: 'medium',
            continuousFlow: false,
            isPaginated: false,
            twoPageView: false,
            marginaliaEnabled: false,
            focusVignette: !isAndroid,
            brightness: 0.85,
          });
          applyBrightnessToDOM(0.85);
        } else if (profile === 'speed-scroll') {
          set({
            theme: 'sepia',
            backgroundColor: 'default',
            textColor: 'default',
            width: isAndroid ? 'full' : 'wide',
            continuousFlow: true,
            isPaginated: false,
            twoPageView: false,
            marginaliaEnabled: false,
            focusVignette: false,
            brightness: 1.0,
          });
          applyBrightnessToDOM(1.0);
        }
      },

      resetToDefaults: () => set(defaultSettings),
    }),
    {
      name: 'shiori-reading-settings',
      version: 5,
      migrate: (persistedState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return defaultSettings;
        }
        return normalizeReadingSettingsState(persistedState);
      },
      merge: (persistedState, currentState) => {
        const normalized = normalizeReadingSettingsState(persistedState);
        return {
          ...currentState,
          ...normalized,
        };
      },
    }
  )
);

// ────────────────────────────────────────────────────────────
// DOM MANIPULATION HELPERS (No React re-renders!)
// ────────────────────────────────────────────────────────────

// Reader theme color maps — applied to the reader container element, NOT <html>
export const READER_THEME_COLORS: Record<ReaderTheme, Record<string, string>> = {
  light: {
    '--bg-primary': '#FDFCFA',
    '--bg-secondary': '#F8F7F5',
    '--bg-elevated': '#FFFFFF',
    '--text-primary': '#1A1817',
    '--text-secondary': '#4A4745',
    '--text-tertiary': '#6E6B68',
    '--text-link': '#2563EB',
    '--text-selection': '#3B82F680',
    '--ui-border': '#E7E5E4',
    '--ui-divider': '#D6D3D1',
    '--ui-hover': 'rgba(0, 0, 0, 0.2)',
    '--ui-active': 'rgba(0, 0, 0, 0.00)',
    '--ui-focus': '#3B82F6',
    '--shadow': 'rgba(0, 0, 0, 0.05)',
    '--overlay': 'rgba(0, 0, 0, 0.2)',
    '--progress-bar': '#3B82F6',
    '--bookmark-color': '#E11D48',
  },

  black: {
    '--bg-primary': '#000000',
    '--bg-secondary': '#0A0A0A',
    '--bg-elevated': '#121212',
    '--text-primary': '#E7E5E4',
    '--text-secondary': '#A8A29E',
    '--text-tertiary': '#78716C',
    '--text-link': '#60A5FA',
    '--text-selection': '#3B82F680',
    '--ui-border': '#262626',
    '--ui-divider': '#333333',
    '--ui-hover': 'rgba(255, 255, 255, 0.4)',
    '--ui-active': 'rgba(255, 255, 255, 0.00)',
    '--ui-focus': '#60A5FA',
    '--shadow': 'rgba(0, 0, 0, 0.5)',
    '--overlay': 'rgba(0, 0, 0, 0.8)',
    '--progress-bar': '#60A5FA',
    '--bookmark-color': '#60A5FA',
  },
  paper: {
    '--bg-primary': '#F5F0E8',
    '--bg-secondary': '#EDE7DB',
    '--bg-elevated': '#FAF7F2',
    '--text-primary': '#2C2416',
    '--text-secondary': '#5C4F3D',
    '--text-tertiary': '#8A7B66',
    '--text-link': '#8B4513',
    '--text-selection': '#D4A57480',
    '--ui-border': '#D4C9B8',
    '--ui-divider': '#C7BAA7',
    '--ui-hover': 'rgba(0, 0, 0, 0.1)',
    '--ui-active': 'rgba(0, 0, 0, 0.00)',
    '--ui-focus': '#8B6914',
    '--shadow': 'rgba(139, 119, 90, 0.12)',
    '--overlay': 'rgba(44, 36, 22, 0.25)',
    '--progress-bar': '#8B6914',
    '--bookmark-color': '#8B6914',
  },
  'paper-dark': {
    '--bg-primary': '#2A2520',
    '--bg-secondary': '#332E28',
    '--bg-elevated': '#3A342D',
    '--text-primary': '#D4C8B8',
    '--text-secondary': '#A89882',
    '--text-tertiary': '#7A6E5E',
    '--text-link': '#D4A574',
    '--text-selection': '#8B691440',
    '--ui-border': '#4A4238',
    '--ui-divider': '#5A5048',
    '--ui-hover': 'rgba(255, 255, 255, 0.2)',
    '--ui-active': 'rgba(255, 255, 255, 0.00)',
    '--ui-focus': '#D4A574',
    '--shadow': 'rgba(0, 0, 0, 0.25)',
    '--overlay': 'rgba(0, 0, 0, 0.45)',
    '--progress-bar': '#D4A574',
    '--bookmark-color': '#D4A574',
  },
  'sepia': {
    '--bg-primary': '#F4ECD8',
    '--bg-secondary': '#EBE0C5',
    '--bg-elevated': '#FAF6EB',
    '--text-primary': '#433422',
    '--text-secondary': '#5C4A35',
    '--text-tertiary': '#7D6B54',
    '--text-link': '#9C5A24',
    '--text-selection': '#9C5A2440',
    '--ui-border': '#D8CDB3',
    '--ui-divider': '#C9BEA2',
    '--ui-hover': 'rgba(0, 0, 0, 0.1)',
    '--ui-active': 'rgba(0, 0, 0, 0.00)',
    '--ui-focus': '#8B5A2B',
    '--shadow': 'rgba(139, 90, 43, 0.12)',
    '--overlay': 'rgba(67, 52, 34, 0.25)',
    '--progress-bar': '#8B5A2B',
    '--bookmark-color': '#8B5A2B',
  },
  'dark': {
    '--bg-primary': '#202020',
    '--bg-secondary': '#2A2A2A',
    '--bg-elevated': '#333333',
    '--text-primary': '#E0E0E0',
    '--text-secondary': '#B0B0B0',
    '--text-tertiary': '#888888',
    '--text-link': '#78909C',
    '--text-selection': '#78909C40',
    '--ui-border': '#444444',
    '--ui-divider': '#555555',
    '--ui-hover': 'rgba(255, 255, 255, 0.2)',
    '--ui-active': 'rgba(255, 255, 255, 0.00)',
    '--ui-focus': '#78909C',
    '--shadow': 'rgba(0, 0, 0, 0.4)',
    '--overlay': 'rgba(0, 0, 0, 0.6)',
    '--progress-bar': '#78909C',
    '--bookmark-color': '#78909C',
  }
};

/**
 * Apply reader theme to a specific DOM element (the reader container).
 * This MUST NOT touch document.documentElement — the app-level theme
 * is managed exclusively by preferencesStore via data-theme="black"|"white".
 */
export const applyReaderThemeToElement = (el: HTMLElement, theme: ReaderTheme) => {
  const colors = READER_THEME_COLORS[theme];
  Object.entries(colors).forEach(([key, value]) => {
    el.style.setProperty(key, value);
  });
  el.setAttribute('data-reader-theme', theme);
};

/**
 * Remove reader theme from a DOM element (cleanup on unmount).
 */
export const removeReaderThemeFromElement = (el: HTMLElement) => {
  const allKeys = Object.keys(READER_THEME_COLORS.light);
  allKeys.forEach((key) => {
    el.style.removeProperty(key);
  });
  el.removeAttribute('data-reader-theme');
};

const applyTextureIntensityToDOM = (intensity: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--texture-intensity', `${intensity}`);
  });
};

const applyUiScaleToDOM = (scale: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--ui-scale', `${scale}`);
  });
};

const applyFontToDOM = (fontFamily: string) => {
  const fontValue = resolveReadingFontCss(fontFamily);
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-font-family', fontValue);
  });
};

const applyFontSizeToDOM = (size: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-font-size', `${size}px`);
  });
};

const applyLineHeightToDOM = (height: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-line-height', `${height}`);
  });
};

const applyParagraphSpacingToDOM = (spacing: string) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-paragraph-spacing', spacing);
  });
};

const applyLetterSpacingToDOM = (spacing: string) => {
  const spacingMap: Record<string, string> = {
    tight: '-0.01em',
    normal: '0',
    relaxed: '0.01em',
    wide: '0.02em',
  };

  const value = spacingMap[spacing] || spacingMap.normal;
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-letter-spacing', value);
  });
};

const applyTextAlignToDOM = (align: string) => {
  const value = align === 'justify' ? 'justify' : 'left';
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-text-align', value);
  });
};

const applyBackgroundColorToDOM = (color: string) => {
  requestAnimationFrame(() => {
    if (color === 'default') {
      document.documentElement.style.removeProperty('--reading-bg-color');
    } else {
      document.documentElement.style.setProperty('--reading-bg-color', color);
    }
  });
};

const applyTextColorToDOM = (color: string) => {
  requestAnimationFrame(() => {
    if (color === 'default') {
      document.documentElement.style.removeProperty('--reading-text-color');
    } else {
      document.documentElement.style.setProperty('--reading-text-color', color);
    }
  });
};

const applyMarginToDOM = (margin: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-margin', `${margin}px`);
  });
};

const applyBrightnessToDOM = (brightness: number) => {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--reading-brightness', `${brightness}`);
  });
};

export const applyAllSettingsToDOM = (state: ReadingSettings) => {
  if (typeof document !== 'undefined') document.documentElement.style.setProperty('--reading-hyphens', state.hyphenate ? 'auto' : 'none');
  applyFontToDOM(state.fontFamily);
  applyFontSizeToDOM(state.fontSize);
  applyLineHeightToDOM(state.lineHeight);
  applyParagraphSpacingToDOM(state.paragraphSpacing);
  applyLetterSpacingToDOM(state.letterSpacing);
  applyTextAlignToDOM(state.textAlign);
  applyBackgroundColorToDOM(state.backgroundColor);
  applyTextColorToDOM(state.textColor);
  applyMarginToDOM(state.margin);
  applyBrightnessToDOM(state.brightness);
  applyTextureIntensityToDOM(state.paperTextureIntensity);
  applyUiScaleToDOM(state.uiScale);
};
