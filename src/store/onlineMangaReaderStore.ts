import { create } from 'zustand';
import { sourceMessage, retryTransfer } from '@/lib/onlineReliability';
import { pluginApi, type Chapter, type Page } from '@/lib/pluginSources';

// Monotonic token for chapter page loads, mirroring libraryStore.ts's requestId
// pattern. Rapid chapter taps (chapter list / next chapter) fire overlapping
// pluginApi.getPages() calls that can resolve out of order; a stale response
// must never clobber the pages, currentPageIndex, or loading state of a newer
// chapter. Each load captures a token and discards its result (success or
// error) if a newer load has started since.
let chapterLoadGen = 0;

interface OnlineMangaReaderState {
  sourceId: string | null;
  contentId: string | null;
  contentTitle: string;
  coverUrl?: string;
  description?: string;
  libraryBookId?: number;
  chapterId: string | null;
  chapters: Chapter[];
  pages: Page[];
  currentPageIndex: number;
  isLoading: boolean;
  error: string | null;

  setSource: (sourceId: string | null) => void;
  setContent: (contentId: string | null, chapters?: Chapter[], contentTitle?: string, coverUrl?: string, description?: string, libraryBookId?: number) => void;
  setChapter: (chapterId: string | null) => Promise<void>;
  setChapters: (chapters: Chapter[]) => void;
  nextPage: () => boolean;
  prevPage: () => boolean;
  goToPage: (index: number) => void;
  loadChapterPages: (sourceId: string, contentId: string, chapterId: string) => Promise<void>;
  reset: () => void;
  addToLibrary: () => Promise<void>;
}

export const useOnlineMangaReaderStore = create<OnlineMangaReaderState>((set, get) => ({
  sourceId: null,
  contentId: null,
  contentTitle: 'Unknown Manga',
  coverUrl: undefined,
  description: undefined,
  libraryBookId: undefined,
  chapterId: null,
  chapters: [],
  pages: [],
  currentPageIndex: 0,
  isLoading: false,
  error: null,

  setSource: (sourceId) => set({ sourceId }),

  setContent: (contentId, chapters = [], contentTitle = 'Unknown Manga', coverUrl, description, libraryBookId) => set({
    contentId,
    chapters,
    contentTitle,
    coverUrl,
    description,
    libraryBookId,
    chapterId: null,
    pages: [],
    currentPageIndex: 0,
    error: null,
  }),

  setChapters: (chapters) => set({ chapters }),

  setChapter: async (chapterId) => {
    const { sourceId, contentId } = get();
    set({ chapterId, pages: [], currentPageIndex: 0, error: null });

    if (!sourceId || !contentId || !chapterId) return;
    await get().loadChapterPages(sourceId, contentId, chapterId);
  },

  nextPage: () => {
    const { currentPageIndex, pages } = get();
    if (currentPageIndex < pages.length - 1) {
      set({ currentPageIndex: currentPageIndex + 1 });
      return true;
    }
    return false;
  },

  prevPage: () => {
    const { currentPageIndex } = get();
    if (currentPageIndex > 0) {
      set({ currentPageIndex: currentPageIndex - 1 });
      return true;
    }
    return false;
  },

  goToPage: (index) => {
    const { pages } = get();
    const clamped = Math.max(0, Math.min(index, Math.max(0, pages.length - 1)));
    set({ currentPageIndex: clamped });
  },

  loadChapterPages: async (sourceId, contentId, chapterId) => {
    const gen = ++chapterLoadGen;
    set({ isLoading: true, error: null });
    try {
      const pages = await retryTransfer(async () => {
        if (gen !== chapterLoadGen) throw new Error('Cancelled');
        return pluginApi.getPages(sourceId, chapterId);
      });
      if (gen !== chapterLoadGen) return; // stale: a newer chapter load owns the state
      const sortedPages = pages.slice().sort((a, b) => a.index - b.index);
      set({ pages: sortedPages, currentPageIndex: 0, isLoading: false });
    } catch (err) {
      if (gen !== chapterLoadGen) return; // stale: don't clear the newer chapter's loading state
      const message = sourceMessage(err);
      set({ isLoading: false, error: message, pages: [] });
    }
  },

  reset: () => {
    chapterLoadGen++;
    set({
      sourceId: null,
      contentId: null,
      contentTitle: 'Unknown Manga',
      coverUrl: undefined,
      description: undefined,
      chapterId: null,
      chapters: [],
      pages: [],
      currentPageIndex: 0,
      isLoading: false,
      error: null,
    });
  },

  addToLibrary: async () => {
    const state = get();
    if (!state.sourceId || !state.contentId) return;

    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const { useLibraryStore } = await import('@/store/libraryStore');
      const { useToastStore } = await import('@/store/toastStore');
      
      const now = new Date().toISOString();
      const book = {
        title: state.contentTitle,
        file_path: `online-manga://${state.sourceId}/${state.contentId}`,
        file_format: 'online-manga',
        domain: 'manga',
        added_date: now,
        modified_date: now,
        language: 'en',
        is_favorite: false,
        cover_path: state.coverUrl,
        uuid: crypto.randomUUID(),
        notes: state.description,
      };

      await invoke('add_book', { book });
      await useLibraryStore.getState().loadInitialBooks();
      useToastStore.getState().addToast({
        title: 'Added to Library',
        description: `${state.contentTitle} has been saved to your library.`,
        variant: 'success',
      });
    } catch (error) {
      console.error('Failed to add online manga to library:', error);
      const { useToastStore } = await import('@/store/toastStore');
      useToastStore.getState().addToast({
        title: 'Error',
        description: 'Failed to add to library',
        variant: 'error',
      });
    }
  },
}));
