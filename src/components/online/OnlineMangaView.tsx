import { nextChapter, seriesKey, useMangaFollowStore } from '@/store/mangaFollowStore';
import { sourceMessage } from '@/lib/onlineReliability';
import { canSkipBrowseFailure, needsCfVerification } from "./browseFailure";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/utils";
import { BookOpen, Loader2, Download, ArrowRight, Search, Filter, X, Flame, Clock, Trophy, Compass, Shield, ExternalLink } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useInView } from "react-intersection-observer";
import {
  useMangaDex,
  type MangaDexManga,
  type MangaDexChapter,
  type BrowseMode,
} from "@/hooks/useMangaDex";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { AppTooltip } from "@/components/ui/tooltip";
import { logger } from "@/lib/logger";


import { useSourceStore } from "@/store/sourceStore";
import { useSourceHealthStore } from "@/store/sourceHealthStore";
import { useOnlineSearchStore } from "@/store/onlineSearchStore";
import { OnlineSearchHeader } from "./OnlineSearchHeader";
import { OnlineSourceSelector } from "./OnlineSourceSelector";
import { DownloadsButton, useDownloadQueueUI } from "./DownloadQueuePanel";
import {
  pluginApi,
  type Chapter as PluginChapter,
  type SearchResult as PluginSearchResult,
} from "@/lib/pluginSources";
import { solveCfChallenge } from "@/cloudflare";
import { useUIStore } from "@/store/uiStore";
import { useOnlineMangaReaderStore } from "@/store/onlineMangaReaderStore";
import { useOnlineMangaBrowseStore } from "@/store/onlineMangaBrowseStore";
import { launchCacheGet, launchCacheSet } from "@/lib/launchCache";
import { useLibraryStore } from "@/store/libraryStore";
import {
  OnlineMangaDetailView,
  type UnifiedChapter,
} from "./OnlineMangaDetailView";
import { MangaBrowseNavBar } from "./MangaBrowseNavBar";
import { HeroMangaBanner } from "./HeroMangaBanner";
import { MangaContentRow } from "./MangaContentRow";
import { ModernBookCard } from "./ModernBookCard";
import { SkeletonGrid } from "./SkeletonLoaders";
import { type CarouselItem } from "./ContentCarousel";
import { api, type ImportResult, type Book } from "@/lib/tauri";
import { parsePageUrl } from "@/lib/utils";
import { openImportedBook } from "./downloadActions";
import { useToast, useToastStore } from "@/store/toastStore";
import { getErrorMessage, isErrorKind } from "@/lib/errors";
import { useTombstoneConfirm } from "@/hooks/useTombstoneConfirm";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { MobileFilterSheet } from "./MobileFilterSheet";
import { openExternal } from "@/lib/externalLinks";
import { isAndroid, isTauri } from "@/lib/tauri";
import { useOnlineDownloadStore } from "@/store/onlineDownloadStore";
import { MangaDownloadDock } from "./MangaDownloadDock";
import { MangaDownloadOptionsDialog } from "./MangaDownloadOptionsDialog";
import {
  buildChapterDownloadTitle,
  extractChapterVolume,
  type ChapterDownloadStatus,
  type ChapterDownloadStatusMap,
} from "./mangaDownloadUtils";

interface NetIpv6Diagnostics {
  hasGlobalIpv6: boolean;
  attestationReachable: boolean;
  suggestions: string[];
}

let onlineMangaSearchTimeout: number | undefined;
const SUPPORTED_QUEUE_FORMATS = [
  "cbz",
  "cbr",
  "epub",
  "pdf",
  "mobi",
  "azw3",
  "docx",
] as const;
const SUPPORTED_QUEUE_FORMATS_LABEL = SUPPORTED_QUEUE_FORMATS.join(", ");

function extractSupportedFormatToken(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;

  const regex =
    /(?:^|[^a-z0-9])(cbz|cbr|epub|pdf|mobi|azw3|docx)(?:[^a-z0-9]|$)/i;
  const match = normalized.match(regex);
  return match?.[1]?.toLowerCase() ?? null;
}

function extractSupportedFormatFromHttpUrl(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  const regex = /\.(cbz|cbr|epub|pdf|mobi|azw3|docx)(?=($|[?#&]))/i;
  const match = normalized.match(regex);
  return match?.[1]?.toLowerCase() ?? null;
}

function getUnsupportedFormatMessage(): string {
  return `Unsupported file type for Torbox queue. Supported formats: ${SUPPORTED_QUEUE_FORMATS_LABEL}. Use a direct link ending with one of these extensions, or a magnet/torrent result with clear format metadata.`;
}

function hasStrongFormatHint(result: PluginSearchResult): boolean {
  const titleHint = extractSupportedFormatToken(result.title);
  if (titleHint) return true;

  const extraFormat = result.extra?.format;
  if (
    typeof extraFormat === "string" &&
    extractSupportedFormatToken(extraFormat)
  )
    return true;

  return false;
}

function isQueueableTorboxCandidate(
  kind: string,
  url: string,
  result: PluginSearchResult,
): boolean {
  const normalizedKind =
    kind === "direct"
      ? url.trim().toLowerCase().startsWith("magnet:")
        ? "magnet"
        : url.trim().toLowerCase().includes(".torrent") ||
            url.trim().toLowerCase().includes("/torrent")
          ? "torrent"
          : "direct"
      : kind;

  if (normalizedKind === "magnet" || normalizedKind === "torrent") {
    return hasStrongFormatHint(result);
  }

  if (normalizedKind === "direct") {
    const normalized = url.trim().toLowerCase();
    const isHttp =
      normalized.startsWith("http://") || normalized.startsWith("https://");
    return isHttp && extractSupportedFormatFromHttpUrl(url) !== null;
  }

  return false;
}

function logPluginFailure(context: string, err: unknown): void {
  const sourceKind =
    err && typeof err === "object"
      ? (err as { sourceKind?: unknown }).sourceKind
      : undefined;
  if (typeof sourceKind === "string") {
    logger.warn(`${context} (${sourceKind}):`, getErrorMessage(err));
    return;
  }
  logger.error(context, err);
}

function getUiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const asObj = error as Record<string, unknown>;
    const maybeMessage = asObj.message;
    if (typeof maybeMessage === "string" && maybeMessage.trim())
      return maybeMessage;
    const maybeError = asObj.error;
    if (typeof maybeError === "string" && maybeError.trim()) return maybeError;
    const maybeData = asObj.data;
    if (maybeData && typeof maybeData === "object") {
      const nested = maybeData as Record<string, unknown>;
      if (typeof nested.message === "string" && nested.message.trim())
        return nested.message;
      if (typeof nested.error === "string" && nested.error.trim())
        return nested.error;
    }
  }
  return fallback;
}

const CF_SOURCE_FALLBACK_URLS: Record<string, string> = {
  toongod: "https://www.toongod.org",
  mangafire: "https://mangafire.to/browse",
  manhwaread: "https://www.manhwaread.com",
  toonily: "https://toonily.com",
};

const BROWSER_RPC_SOURCES = new Set(["mangafire", "manhwaread", "toongod"]);

function getCfVerifyUrl(
  sourceId: string | null | undefined,
  website?: string | null,
): string | null {
  if (!sourceId) return null;
  if (sourceId === "mangafire") return CF_SOURCE_FALLBACK_URLS.mangafire;
  return website?.trim() || CF_SOURCE_FALLBACK_URLS[sourceId] || null;
}

export function OnlineMangaView() {
  const isMobile = useIsMobile();
  const searchQuery = useOnlineSearchStore(
    (state) => state.queries["online-manga"],
  );
  const setSearchQuery = useOnlineSearchStore((state) => state.setQueryForKind);
  const [results, setResults] = useState<MangaDexManga[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [hasSearched, setHasSearched] = useState(false);
  const selectedManga = useOnlineMangaBrowseStore(
    (state) => state.selectedManga,
  );
  const selectedPluginManga = useOnlineMangaBrowseStore(
    (state) => state.selectedPluginManga,
  );
  const setSelectedManga = useOnlineMangaBrowseStore(
    (state) => state.setSelectedManga,
  );
  const setSelectedPluginManga = useOnlineMangaBrowseStore(
    (state) => state.setSelectedPluginManga,
  );
  const clearSelection = useOnlineMangaBrowseStore(
    (state) => state.clearSelection,
  );
  const [chapters, setChapters] = useState<MangaDexChapter[]>([]);
  const [pluginPageSize, setPluginPageSize] = useState(20);
  const [pluginResults, setPluginResults] = useState<PluginSearchResult[]>([]);
  const [pluginChapters, setPluginChapters] = useState<PluginChapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [cfVerifying, setCfVerifying] = useState(false);
  const [cfVerifyUrl, setCfVerifyUrl] = useState<string | null>(null);
  const [cfVerifyMsg, setCfVerifyMsg] = useState<string | null>(null);
  const [netDiag, setNetDiag] = useState<NetIpv6Diagnostics | null>(null);
  const [netDiagChecking, setNetDiagChecking] = useState(false);
  const [netDiagError, setNetDiagError] = useState<string | null>(null);
  const [queueingManga, setQueueingManga] = useState<Record<string, boolean>>(
    {},
  );
  const [hasTorboxKey, setHasTorboxKey] = useState(false);
  const [isSavingToLibrary, setIsSavingToLibrary] = useState(false);
  const { confirmTombstones, tombstoneDialog } = useTombstoneConfirm();
  const libraryBooks = useLibraryStore((s) => s.books);
  const [lastReadChapterId, setLastReadChapterId] = useState<
    string | undefined
  >();
  const setCurrentView = useUIStore((state) => state.setCurrentView);
  const {
    success: showSuccessToast,
    error: showErrorToast,
    info: showInfoToast,
  } = useToast();
  const setSource = useOnlineMangaReaderStore((state) => state.setSource);
  const setContent = useOnlineMangaReaderStore((state) => state.setContent);
  const setChapter = useOnlineMangaReaderStore((state) => state.setChapter);
  const sources = useSourceStore((state) => state.sources);
  const primarySourceByKind = useSourceStore(
    (state) => state.primarySourceByKind,
  );

  const mangaSources = useMemo(
    () => sources.filter((source) => source.kind === "manga" && source.id !== "nyaa"),
    [sources],
  );
  const enabledSources = useMemo(
    () => mangaSources.filter((source) => source.enabled && source.implemented),
    [mangaSources],
  );
  const activeSource = useMemo(() => {
    const preferredId = primarySourceByKind.manga;
    const preferred = enabledSources.find(
      (source) => source.id === preferredId,
    );
    return preferred ?? enabledSources[0];
  }, [enabledSources, primarySourceByKind.manga]);

  const isMangaDexEnabled = activeSource?.id === "mangadex";
  const isPluginMangaSource =
    activeSource?.id !== "mangadex" && activeSource?.kind === "manga";
  const activePluginSourceId = isPluginMangaSource ? activeSource?.id : null;

  const getSourceWebsite = useCallback(
    (sourceId: string | null | undefined): string | undefined => {
      if (!sourceId) return undefined;
      return sources.find((s) => s.id === sourceId)?.website;
    },
    [sources],
  );

  const reportPluginError = useCallback(
    (sourceId: string | null | undefined, message: string) => {
      if (sourceId && !/cancel/i.test(message)) useSourceHealthStore.getState().recordFailure(sourceId, 'error');
      setPluginError(sourceMessage(message));
      if (needsCfVerification(message)) {
        setCfVerifyUrl(getCfVerifyUrl(sourceId, getSourceWebsite(sourceId)));
      } else {
        setCfVerifyUrl(null);
      }
    },
    [getSourceWebsite],
  );

  const [browseReloadTrigger, setBrowseReloadTrigger] = useState(0);

  const [lastSearchedQuery, setLastSearchedQuery] = useState("");

  // Browse mode state
  const [activeGenres, setActiveGenres] = useState<string[]>([]);
  const [activeTypes, setActiveTypes] = useState<string[]>([]);
  const [activeMode, setActiveMode] = useState<string>("");
  const [advancedBrowseResults, setAdvancedBrowseResults] = useState<
    MangaDexManga[]
  >([]);
  const [isAdvancedBrowseLoading, setIsAdvancedBrowseLoading] = useState(false);
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false);

  const [browsePage, setBrowsePage] = useState(1);
  const [hasMoreBrowseResults, setHasMoreBrowseResults] = useState(true);

  const { ref: loadMoreRef, inView: loadMoreInView } = useInView({
    threshold: 0.1,
    rootMargin: "400px",
  });

  const isAdvancedFilterActive =
    activeGenres.length > 0 || activeTypes.length > 0 || activeMode !== "";

  const [browseData, setBrowseData] = useState<
    Record<BrowseMode, MangaDexManga[]>
  >({
    popular: [],
    latest: [],
    recent: [],
    "top-rated": [],
  });
  const {
    searchManga,
    browseManga,
    getChapters,
    error: mangadexError,
    setError: setMangadexError,
  } = useMangaDex();
  const [browseLoading, setBrowseLoading] = useState<
    Record<BrowseMode, boolean>
  >({
    popular: false,
    latest: false,
    recent: false,
    "top-rated": false,
  });
  const searchGeneration = useRef(0);
  const [searchLoading, setSearchLoading] = useState(false);

  // We determine the overall "loading" state.
  // For others, it's the active browse modes that are loading.
  const isAnyBrowseLoading = Object.values(browseLoading).some(Boolean);
  const isAnySearchLoading = searchLoading;

  // Overall display loading

  const [browseInitialized, setBrowseInitialized] = useState(false);

  const activeChapterDownloads = useRef(new Map<string, {
    chapterTitle: string; chapterIndex: number; totalChapters: number;
    progress: number; total: number;
  }>());
  const [downloadProgress, setDownloadProgress] = useState<{
    chapterTitle: string;
    progress: number;
    total: number;
    chapterIndex?: number;
    totalChapters?: number;
  } | null>(null);
  const importedChapters = useRef(new Map<string, string>());
  const [chapterDownloadStatus, setChapterDownloadStatus] =
    useState<ChapterDownloadStatusMap>({});
  const detailRequest = useRef(0);
  const restoreOffline = useCallback(async (source: string, content: string, request: number) => {
    const paths = useMangaFollowStore.getState().series[seriesKey(source, content)]?.paths;
    if (!paths) return;
    try {
      const books = await api.getBooksByPaths(Object.values(paths));
      if (detailRequest.current !== request) return;
      const available = new Set(books.filter(book => !book.in_trash).map(book => book.file_path));
      const statuses: ChapterDownloadStatusMap = {};
      for (const [id, path] of Object.entries(paths)) {
        if (!available.has(path)) continue;
        importedChapters.current.set(id, path);
        statuses[id] = 'done';
      }
      setChapterDownloadStatus(prev => ({ ...statuses, ...prev }));
    } catch (error) {
      logger.warn('Could not check offline chapters', error);
    }
  }, []);
  const [downloadOptionsOpen, setDownloadOptionsOpen] =
    useState(false);

  useEffect(() => {
    const unlisten = listen<{
      chapter_id: string;
      chapter_title: string;
      pages_downloaded: number;
      total_pages: number;
    }>("online-manga-download-progress", (event) => {
      const { chapter_id, pages_downloaded, total_pages } = event.payload;
      const current = activeChapterDownloads.current.get(chapter_id);
      if (!current || total_pages <= 0) return;
      const next = { ...current, progress: Math.min(pages_downloaded, total_pages), total: total_pages };
      activeChapterDownloads.current.set(chapter_id, next);
      setDownloadProgress(next);
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  useEffect(() => {
    api
      .getTorboxKey()
      .then((key) => setHasTorboxKey(Boolean(key)))
      .catch(() => setHasTorboxKey(false));
  }, []);

  const hasEnabledMangaSource = enabledSources.length > 0;
  const sourceSupportsTorboxTorrents = Boolean(activeSource?.torboxCompatible);

  useEffect(() => {
    let expectedPath: string | undefined;
    if (selectedPluginManga) {
      const sourceIdForLib =
        (selectedPluginManga.extra as any)?.librarySourceId ??
        activePluginSourceId!;
      expectedPath = `online-manga://${sourceIdForLib}/${selectedPluginManga.id}`;
    } else if (selectedManga) {
      expectedPath = `online-manga://mangadex/${selectedManga.id}`;
    }

    if (expectedPath) {
      const libraryBook = libraryBooks.find(
        (b) => b.file_path === expectedPath,
      );
      if (libraryBook?.id) {
        api
          .getReadingProgress(libraryBook.id)
          .then((progress) => {
            if (progress && progress.currentLocation) {
              const parts = progress.currentLocation.split("|");
              setLastReadChapterId(parts[0]);
            } else {
              setLastReadChapterId(undefined);
            }
          })
          .catch(console.error);
      } else {
        setLastReadChapterId(undefined);
      }
    } else {
      setLastReadChapterId(undefined);
    }
  }, [selectedManga, selectedPluginManga, libraryBooks, activePluginSourceId]);

  // Load browse data on mount or when active source changes
  useEffect(() => {
    if (!activeSource) return;
    let cancelled = false;
    const activeTimeouts = new Set<number>();
    const isBrowserRpcSource = BROWSER_RPC_SOURCES.has(activeSource.id);
    const rowTimeoutMs = isBrowserRpcSource ? 45_000 : 15_000;
    const rowTimeoutSecs = Math.round(rowTimeoutMs / 1000);

    // We want to reload if the source changes, so we reset initialized if it changed
    // But since this is simple, we can just clear and reload every time activeSource changes.
    let rowError: string | undefined;
    let hasRows = false;
    const loadBrowseData = async (mode: BrowseMode) => {
      // Slice 10 (instant launch): seed from the launch cache first so the
      // section paints last session's rows in a split second — no skeleton —
      // then refresh in the background and swap when fresh data arrives.
      const cacheKey = `browse:${activeSource.id}:${mode}:20`;
      const cached = launchCacheGet<MangaDexManga[]>(cacheKey);
      if (cached && cached.length > 0) {
        setBrowseData((prev) => ({ ...prev, [mode]: cached }));
      }
      setBrowseLoading((prev) => ({ ...prev, [mode]: true }));
      // Bound each row so a blocked/hung source can't stall forever while still giving
      // BrowserRpc sources (MangaFire, ManhwaRead) enough time to warm & report CF status.
      const withRowTimeout = <T,>(p: Promise<T>, label: string): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const t = window.setTimeout(
            () => {
              activeTimeouts.delete(t);
              reject(new Error(`${label} timed out after ${rowTimeoutSecs}s`));
            },
            rowTimeoutMs,
          );
          activeTimeouts.add(t);
          p.then(
            (v) => {
              window.clearTimeout(t);
              activeTimeouts.delete(t);
              resolve(v);
            },
            (e) => {
              window.clearTimeout(t);
              activeTimeouts.delete(t);
              reject(e);
            },
          );
        });
      try {
        if (activeSource.id === "mangadex") {
          const data = await withRowTimeout(browseManga(mode, 1, 20), `Browse ${mode}`);
          if (cancelled) return false;
          if (data.length) hasRows = true;
          launchCacheSet(cacheKey, data);
          setBrowseData((prev) => ({ ...prev, [mode]: data }));
          return true;
        } else {
          const raw = await withRowTimeout(
            pluginApi.browse(activeSource.id, mode, 1, 20),
            `Browse ${mode}`,
          );
          if (cancelled) return false;
          const data: MangaDexManga[] = raw.map((item) => ({
            id: item.id,
            title: item.title,
            description: item.summary || item.description || "",
            coverUrl: item.coverUrl || item.cover_url,
          }));
          if (data.length) {
            hasRows = true;
            useSourceHealthStore.getState().recordSuccess(activeSource.id);
          }
          launchCacheSet(cacheKey, data);
          setBrowseData((prev) => ({ ...prev, [mode]: data }));
          return true;
        }
      } catch (err) {
        if (cancelled) return false;
        const message = getErrorMessage(err);
        logPluginFailure(
          `Failed to load ${mode} manga for ${activeSource.id}:`,
          err,
        );
        // Surface the graceful source error (e.g. Cloudflare block) instead
        // of leaving the section silently empty.
        if (activeSource.id !== "mangadex" && canSkipBrowseFailure(message)) {
          rowError ??= message;
          return true;
        }
        reportPluginError(activeSource.id, message);
        return false;
      } finally {
        if (!cancelled) setBrowseLoading((prev) => ({ ...prev, [mode]: false }));
      }
    };

    setPluginError(null);
    setBrowseLoading({ popular: false, latest: false, recent: false, "top-rated": false });
    // Reset data before fetching
    setBrowseData({ popular: [], latest: [], recent: [], "top-rated": [] });
    setBrowseInitialized(true);

    // Load browse modes: MangaDex supports high concurrency; plugins use sequential loading to prevent RPC bridge contention
    if (activeSource.id === "mangadex") {
      void loadBrowseData("popular");
      void loadBrowseData("latest");
      void loadBrowseData("recent");
      void loadBrowseData("top-rated");
    } else {
      const loadSequentially = async () => {
        const ok = await loadBrowseData("popular");
        if (!ok || cancelled) {
          // If primary mode timed out or failed (e.g. Cloudflare block), stop sequential loading
          // immediately so the user isn't stuck waiting for cascading timeouts.
          return;
        }
        if (!(await loadBrowseData("latest")) || cancelled) return;
        if (!(await loadBrowseData("recent")) || cancelled) return;
        if (!(await loadBrowseData("top-rated")) || cancelled) return;
        if (!hasRows && rowError) reportPluginError(activeSource.id, rowError);
      };
      void loadSequentially();
    }

    // Reset browse page
    setBrowsePage(1);
    setHasMoreBrowseResults(true);
    setAdvancedBrowseResults([]);
    return () => {
      cancelled = true;
      for (const t of activeTimeouts) {
        window.clearTimeout(t);
      }
      activeTimeouts.clear();
    };
  }, [activeSource?.id, browseReloadTrigger]); // Re-run when source ID or reload trigger changes

  // Load advanced browse data when filters change or page increments
  useEffect(() => {
    if (!activeSource || !isAdvancedFilterActive) return;

    let stale = false;
    const loadAdvancedBrowse = async () => {
      if (browsePage === 1) {
        setIsAdvancedBrowseLoading(true);
      }
      try {
        setPluginError(null);
        const mode = activeMode || "latest";
        const limit = 40;
        
        let data: MangaDexManga[] = [];
        if (activeSource.id === "mangadex") {
          // For MangaDex we still use pluginApi behind the scenes, but useMangaDex manages it.
          // Since MangaDex browse by genre via plugin might not support genres nicely if not mapped,
          // but we will pass it anyway if supported by plugin
          const raw = await pluginApi.browse(
            "mangadex",
            mode,
            browsePage,
            limit,
            activeGenres.length > 0 ? activeGenres : undefined,
            activeTypes.length > 0 ? activeTypes : undefined
          );
          data = raw.map((item) => ({
            id: item.id,
            title: item.title,
            description: item.summary || item.description || "",
            coverUrl: item.coverUrl || item.cover_url,
          }));
        } else {
          const raw = await pluginApi.browse(
            activeSource.id,
            mode,
            browsePage,
            limit,
            activeGenres.length > 0 ? activeGenres : undefined,
            activeTypes.length > 0 ? activeTypes : undefined,
          );
          data = raw.map((item) => ({
            id: item.id,
            title: item.title,
            description: item.summary || item.description || "",
            coverUrl: item.coverUrl || item.cover_url,
          }));
        }
        
        if (stale) return;
        if (data.length === 0) {
          setHasMoreBrowseResults(false);
        } else {
          // If the API returns fewer than 10 results, it's highly likely to be the last page,
          // but relying on data.length === 0 is the most bulletproof for all plugins.
          // However, if we get nothing, we definitely stop.
          setHasMoreBrowseResults(true);
        }

        setAdvancedBrowseResults(prev => browsePage === 1 ? data : [...prev, ...data]);
      } catch (err) {
        if (stale) return;
        logger.error(
          `Failed to load advanced browse results for ${activeSource.id}:`,
          err,
        );
        reportPluginError(activeSource.id, getErrorMessage(err));
        if (browsePage === 1) setAdvancedBrowseResults([]);
        setHasMoreBrowseResults(false);
      } finally {
        if (!stale) setIsAdvancedBrowseLoading(false);
      }
    };

    void loadAdvancedBrowse();
    return () => {
      stale = true;
      setIsAdvancedBrowseLoading(false);
    };
  }, [
    activeSource?.id,
    activeGenres,
    activeTypes,
    activeMode,
    isAdvancedFilterActive,
    browseReloadTrigger,
    browsePage
  ]);

  // Handle infinite scroll
  useEffect(() => {
    if (loadMoreInView && hasMoreBrowseResults && !isAdvancedBrowseLoading) {
      setBrowsePage(prev => prev + 1);
    }
  }, [loadMoreInView, hasMoreBrowseResults, isAdvancedBrowseLoading]);

  // Reset page when filter changes
  useEffect(() => {
    setBrowsePage(1);
    setHasMoreBrowseResults(true);
  }, [activeGenres, activeTypes, activeMode, activeSource?.id]);

  const handleRandomClick = () => {
    const listToChooseFrom = isAdvancedFilterActive
      ? advancedBrowseResults
      : browseData.popular;
    if (listToChooseFrom.length > 0) {
      const randomIndex = Math.floor(Math.random() * listToChooseFrom.length);
      const randomManga = listToChooseFrom[randomIndex];

      if (isPluginMangaSource) {
        // Need to find the plugin result that matches this mangadex format
        const matchingResult = pluginResults.find(
          (r) => r.id === randomManga.id,
        );
        if (matchingResult) {
          void handleViewPluginChapters(matchingResult);
        } else {
          // It might be from browse, not search. Since handleSelectPluginManga takes a PluginSearchResult
          // we can construct one
          void handleViewPluginChapters({
            id: randomManga.id,
            title: randomManga.title,
            cover_url: randomManga.coverUrl || "",
            summary: randomManga.description,
          });
        }
      } else {
        void handleViewChapters(randomManga);
      }
    }
  };
  // Convert MangaDexManga to CarouselItem
  const toCarouselItems = useCallback(
    (manga: MangaDexManga[]): CarouselItem[] => {
      return manga.map((m) => ({
        id: m.id,
        title: m.title,
        coverUrl: m.coverUrl,
        subtitle: m.author || m.status,
      }));
    },
    [],
  );

  const handleSearch = useCallback(
    async (page: number = 1, queryOverride?: string) => {
      const query = (queryOverride ?? searchQuery).trim();
      if (!query) return;
      window.clearTimeout(onlineMangaSearchTimeout);
      const request = ++searchGeneration.current;

      if (isMangaDexEnabled) {
        logger.info("Searching MangaDex:", { query, page });

        const result = await searchManga(query, page, 20);

        if (request === searchGeneration.current && result) {
          setResults(result.data);
          setTotalResults(result.total);
          setCurrentPage(page);
          setHasSearched(true);
          setLastSearchedQuery(query);
        }

        return;
      }

      if (activePluginSourceId) {
        setSearchLoading(true);
        setPluginError(null);
        setCfVerifyUrl(null);
        setCfVerifyMsg(null);
        setChapters([]);
        setResults([]);
        setTotalResults(0);
        setCurrentPage(1);

        try {
          logger.info("Searching plugin manga source:", {
            query,
            sourceId: activePluginSourceId,
          });
          if (activePluginSourceId === "toontop") {
            const result = await pluginApi.searchWithMeta(activePluginSourceId, query, page);
            if (request !== searchGeneration.current) return;
            setPluginResults(result.items);
            setTotalResults(result.total ?? result.items.length);
            setPluginPageSize(result.limit || 24);
            setCurrentPage(page);
          } else {
            const items = await pluginApi.search(activePluginSourceId, query, page);
            if (request !== searchGeneration.current) return;
            setPluginResults(items);
          }
          useSourceHealthStore.getState().recordSuccess(activePluginSourceId);
          setHasSearched(true);
          setLastSearchedQuery(query);
        } catch (err) {
          if (request !== searchGeneration.current) return;
          const message = getErrorMessage(err) || "Failed to search plugin source";
          logPluginFailure("Plugin manga search failed:", err);
          reportPluginError(activePluginSourceId, message);
          setPluginResults([]);
        } finally {
          if (request === searchGeneration.current) setSearchLoading(false);
        }
      }
    },
    [
      activePluginSourceId,
      isMangaDexEnabled,
      reportPluginError,
      searchManga,
      searchQuery,
    ],
  );

  // Scope results and pending debounced searches to the selected source.
  useEffect(() => {
    const trimmed = searchQuery.trim();
    const pending = window.setTimeout(() => {
      setPluginResults([]);
      setResults([]);
      setLastSearchedQuery("");
      setHasSearched(false);
      setSearchLoading(false);
      if (trimmed && (isMangaDexEnabled || activePluginSourceId)) {
        void handleSearch(1, trimmed);
      }
    }, 0);
    return () => {
      searchGeneration.current += 1;
      window.clearTimeout(pending);
      window.clearTimeout(onlineMangaSearchTimeout);
    };
    // Query edits are handled by scheduleSearch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePluginSourceId, isMangaDexEnabled]);

  const visibleResults = useMemo(() => {
    if (!isMangaDexEnabled || searchQuery.trim().length === 0) return [];
    return results;
  }, [isMangaDexEnabled, searchQuery, results]);

  const visiblePluginResults = useMemo(() => {
    if (!isPluginMangaSource || searchQuery.trim().length === 0) return [];
    return pluginResults;
  }, [isPluginMangaSource, searchQuery, pluginResults]);

  const visibleTotalResults =
    searchQuery.trim().length === 0 || !isMangaDexEnabled ? 0 : totalResults;
  const visibleCurrentPage =
    searchQuery.trim().length === 0 || !isMangaDexEnabled ? 1 : currentPage;
  const hasVisibleSearched =
    hasSearched &&
    searchQuery.trim().length > 0 &&
    (isMangaDexEnabled || isPluginMangaSource);
  const displayLoading = isAnySearchLoading || (!hasVisibleSearched && isAnyBrowseLoading);
  const totalPages = Math.ceil(visibleTotalResults / 20);

  // Check if screen currently has no manga loaded yet
  const isScreenEmpty = useMemo(() => {
    if (hasVisibleSearched) {
      return isPluginMangaSource
        ? visiblePluginResults.length === 0
        : visibleResults.length === 0;
    }
    if (isAdvancedFilterActive) {
      return advancedBrowseResults.length === 0;
    }
    const hasPopular = Boolean(browseData.popular && browseData.popular.length > 0);
    const hasLatest = Boolean(browseData.latest && browseData.latest.length > 0);
    const hasTopRated = Boolean(browseData["top-rated"] && browseData["top-rated"].length > 0);
    return !hasPopular && !hasLatest && !hasTopRated;
  }, [
    hasVisibleSearched,
    isPluginMangaSource,
    visiblePluginResults.length,
    visibleResults.length,
    isAdvancedFilterActive,
    advancedBrowseResults.length,
    browseData,
  ]);

  const [cfPopupDismissed, setCfPopupDismissed] = useState(false);

  // Automatically dismiss popup when an error occurs
  useEffect(() => {
    if (pluginError) {
      setCfPopupDismissed(true);
    }
  }, [pluginError]);

  // Reset dismissal when a new search or loading operation starts
  useEffect(() => {
    if (displayLoading) {
      setCfPopupDismissed(false);
    }
  }, [displayLoading, activeSource?.id, searchQuery]);

  const showCfBypassPopup =
    !isAndroid &&
    activeSource?.id === "mangafire" &&
    displayLoading &&
    isScreenEmpty &&
    !pluginError &&
    !cfPopupDismissed;

  const scheduleSearch = useCallback(
    (value: string, force = false) => {
      setSearchQuery("manga", value);

      const trimmed = value.trim();
      if (!trimmed || (!isMangaDexEnabled && !isPluginMangaSource)) {
        ++searchGeneration.current;
        setSearchLoading(false);
        setLastSearchedQuery("");
        setHasSearched(false);
        window.clearTimeout(onlineMangaSearchTimeout);
        return;
      }

      window.clearTimeout(onlineMangaSearchTimeout);
      onlineMangaSearchTimeout = window.setTimeout(() => {
        if (!force && trimmed === lastSearchedQuery) return;
        void handleSearch(1, trimmed);
      }, 300);
    },
    [
      handleSearch,
      isMangaDexEnabled,
      isPluginMangaSource,
      lastSearchedQuery,
      setSearchQuery,
    ],
  );

  const handleViewPluginChapters = useCallback(async (manga: PluginSearchResult) => {
    // If the manga was opened from the library, use the stored sourceId; otherwise fall back to the active one
    const effectiveSourceId =
      (manga.extra as any)?.librarySourceId ?? activePluginSourceId;
    if (!effectiveSourceId) return;

    setSelectedManga(null);
    setSelectedPluginManga(manga);
    setPluginChapters([]);
    setChaptersLoading(true);
    const request = ++detailRequest.current;
    importedChapters.current = new Map();
    const offline = restoreOffline(effectiveSourceId, manga.id, request);
    setChapterDownloadStatus({});
    setPluginError(null);
    setCfVerifyUrl(null);
    setCfVerifyMsg(null);

    try {
      const chapterList = await pluginApi.getChapters(
        effectiveSourceId,
        manga.id,
      );
      await offline;
      if (request !== detailRequest.current) return;
      useSourceHealthStore.getState().recordSuccess(effectiveSourceId);
      setPluginChapters(chapterList);
    } catch (err) {
      if (request !== detailRequest.current) return;
      const message = getErrorMessage(err) || "Failed to load plugin chapters";
      logPluginFailure("Plugin chapters load failed:", err);
      reportPluginError(effectiveSourceId, message);
      setPluginChapters([]);
    } finally {
      if (request === detailRequest.current) setChaptersLoading(false);
    }
  }, [restoreOffline, activePluginSourceId, reportPluginError, setSelectedManga, setSelectedPluginManga]);

  // Handle manual verification from the Cloudflare modal or error banner
  const handleManualCfVerify = useCallback(async () => {
    const librarySourceId = (selectedPluginManga?.extra as any)?.librarySourceId as string | undefined;
    const effectiveSourceId = librarySourceId ?? activeSource?.id;
    if (!effectiveSourceId) return;
    setCfVerifying(true);
    setCfVerifyMsg(null);
    try {
      const website =
        effectiveSourceId === activeSource?.id
          ? activeSource.website
          : getSourceWebsite(effectiveSourceId);
      const verifyUrl =
        cfVerifyUrl ?? getCfVerifyUrl(effectiveSourceId, website);
      if (!verifyUrl) {
        setCfVerifyMsg("Verification failed: no source URL available");
        return;
      }
      await solveCfChallenge(verifyUrl, "visible");
      setCfVerifyMsg("Verification completed — loading manga now.");
      setCfPopupDismissed(true);
      setPluginError(null);
      if (selectedPluginManga) {
        await handleViewPluginChapters(selectedPluginManga);
      } else if (hasVisibleSearched) {
        scheduleSearch(searchQuery, true);
      } else {
        setBrowseReloadTrigger((prev) => prev + 1);
      }
    } catch (err) {
      console.warn("[CF] verify failed:", err);
      setCfVerifyMsg(`Verification failed: ${getErrorMessage(err)}`);
    } finally {
      setCfVerifying(false);
    }
  }, [
    activeSource,
    cfVerifyUrl,
    getSourceWebsite,
    handleViewPluginChapters,
    hasVisibleSearched,
    scheduleSearch,
    searchQuery,
    selectedPluginManga,
  ]);

  const handleRetryBrowse = useCallback(() => {
    setPluginError(null);
    setCfVerifyMsg(null);
    setCfPopupDismissed(false);
    if (searchQuery.trim()) {
      scheduleSearch(searchQuery, true);
    } else {
      setBrowseReloadTrigger((prev) => prev + 1);
    }
  }, [scheduleSearch, searchQuery]);

  const isCloudflareOrSourceBlocked = needsCfVerification(pluginError);

  const handleViewChapters = useCallback(
    async (manga: MangaDexManga) => {
      console.log("handleViewChapters FIRED!");
      // setSelectedManga already clears the plugin selection via the store
      // action — do NOT call setSelectedPluginManga(null) here: it would
      // null selectedManga too (batched), silently killing the navigation.
      setSelectedManga(manga);
      setChapters([]);
      setChaptersLoading(true);
      setPluginError(null);
      const request = ++detailRequest.current;
      importedChapters.current = new Map();
      const offline = restoreOffline('mangadex', manga.id, request);
      setChapterDownloadStatus({});

      try {
        const chapterList = await getChapters(manga.id);
        await offline;
        if (request !== detailRequest.current) return;
        useSourceHealthStore.getState().recordSuccess('mangadex');
        setChapters(chapterList);
      } catch (err) {
        if (request !== detailRequest.current) return;
        useSourceHealthStore.getState().recordFailure('mangadex', 'error');
        logger.error("Failed to load MangaDex chapters:", err);
        setPluginError(sourceMessage(err));
        setChapters([]);
      } finally {
        if (request === detailRequest.current) setChaptersLoading(false);
      }
    },
    [getChapters, restoreOffline, setSelectedManga],
  );

  // Handle carousel item click - find manga in browse data and show chapters
  const handleCarouselItemClick = useCallback(
    (item: CarouselItem) => {
      // Find the full manga data from browse data
      const allBrowseManga = [
        ...browseData.popular,
        ...browseData.latest,
        ...browseData.recent,
        ...browseData["top-rated"],
      ];
      const manga = allBrowseManga.find((m) => m.id === item.id);
      if (manga) {
        if (isMangaDexEnabled) {
          void handleViewChapters(manga);
        } else {
          void handleViewPluginChapters({
            id: manga.id,
            title: manga.title,
            description: manga.description,
            coverUrl: manga.coverUrl,
          });
        }
      } else {
        // Diagnostic: a card rendered without matching browse data is a
        // silent no-op. If you see this in the console, the card's item id
        // ({item.id}) doesn't exist in browseData — stale HMR/vite cache is
        // the usual cause (clear node_modules/.vite and restart the dev server).
        console.warn(
          `[MangaView] card click ignored: no browse item for id "${item.id}" ` +
            `(popular=${browseData.popular.length} latest=${browseData.latest.length} ` +
            `recent=${browseData.recent.length} top=${browseData["top-rated"].length})`,
        );
      }
    },
    [
      browseData,
      handleViewChapters,
      isMangaDexEnabled,
      handleViewPluginChapters,
    ],
  );

  const openInBrowser = useCallback(async (url: string) => {
    try {
      // On Android/Tauri, window.open() returns null and location.assign()
      // would hijack the entire app webview — use the system browser instead.
      // openExternal handles Android (ACTION_VIEW intent via `open_url`)
      // and desktop Tauri (shell plugin) internally.
      if (isTauri && isAndroid) {
        await openExternal(url);
        return;
      }
      const openedWindow = window.open(url, "_blank", "noopener,noreferrer");
      if (!openedWindow) {
        // Desktop Tauri: shell open as fallback (never navigate the app)
        if (isTauri) {
          await openExternal(url);
        }
        // Web browser fallback only — safe because desktop browsers support multi-window
      }
    } catch {
      // Silently fail — never navigate the app away
    }
  }, []);

  const extractTorboxCandidate = useCallback(
    (manga: PluginSearchResult): { kind: string; url: string } | null => {
      const extra = manga.extra ?? {};
      const fallbackDescription =
        typeof manga.description === "string"
          ? manga.description.trim()
          : typeof manga.summary === "string"
            ? manga.summary.trim()
            : "";

      const candidates = [
        { raw: extra.magnet_url, hint: "magnet" },
        { raw: extra.torrent_url, hint: "torrent" },
        { raw: extra.magnet, hint: "magnet" },
        { raw: extra.magnet_link, hint: "magnet" },
        { raw: extra.magnetLink, hint: "magnet" },
        { raw: extra.torrent, hint: "torrent" },
        { raw: extra.torrent_link, hint: "torrent" },
        { raw: extra.torrentLink, hint: "torrent" },
        { raw: manga.url, hint: undefined },
        {
          raw:
            fallbackDescription.toLowerCase().startsWith("magnet:") ||
            fallbackDescription.toLowerCase().startsWith("magnet|")
              ? fallbackDescription
              : undefined,
          hint: "magnet",
        },
      ];

      for (const candidate of candidates) {
        if (typeof candidate.raw !== "string") continue;
        const parsed = parsePageUrl(candidate.raw);
        if (!parsed.url) continue;

        let kind = parsed.kind;
        if (kind === "direct" && candidate.hint) {
          kind = candidate.hint;
        }

        return { kind, url: parsed.url };
      }

      return null;
    },
    [],
  );

  const pluginResultWithTorboxSource = useMemo(
    () =>
      visiblePluginResults.map((item) => ({
        item,
        torboxSource: extractTorboxCandidate(item),
      })),
    [extractTorboxCandidate, visiblePluginResults],
  );

  const handleQueueInTorbox = useCallback(
    async (manga: PluginSearchResult) => {
      const torboxSource = extractTorboxCandidate(manga);
      if (!torboxSource) {
        const message = "No Torbox source link found for this manga result.";
        setPluginError(sourceMessage(message));
        showErrorToast("Torbox source missing", message);
        return;
      }

      setQueueingManga((prev) => ({ ...prev, [manga.id]: true }));
      setPluginError(null);

      try {
        const normalizedKind = (() => {
          if (torboxSource.kind !== "direct") return torboxSource.kind;
          const normalized = torboxSource.url.trim().toLowerCase();
          if (normalized.startsWith("magnet:")) return "magnet";
          if (
            normalized.includes(".torrent") ||
            normalized.includes("/torrent")
          )
            return "torrent";
          return "direct";
        })();

        if (
          normalizedKind === "magnet" ||
          normalizedKind === "torrent" ||
          normalizedKind === "direct"
        ) {
          if (
            !isQueueableTorboxCandidate(normalizedKind, torboxSource.url, manga)
          ) {
            const message = getUnsupportedFormatMessage();
            setPluginError(sourceMessage(message));
            showErrorToast("Cannot send to Torbox", message);
            return;
          }

          await api.addToTorboxQueue(torboxSource.url);
          showSuccessToast(
            "Queued in Torbox",
            `${manga.title} was queued. Opening Torbox view now.`,
          );
          setCurrentView("torbox-manga");
        } else if (normalizedKind === "anna" || normalizedKind === "external") {
          openInBrowser(torboxSource.url);
          showInfoToast(
            "Opened source in browser",
            "This result should be opened directly in your browser.",
          );
        } else {
          const message = `Unsupported source kind '${normalizedKind}' for Torbox queue.`;
          setPluginError(sourceMessage(message));
          showErrorToast("Cannot send to Torbox", message);
        }
      } catch (err) {
        const message = getUiErrorMessage(
          err,
          "Failed to queue manga in Torbox",
        );
        setPluginError(sourceMessage(message));
        showErrorToast("Torbox queue failed", message);
      } finally {
        setQueueingManga((prev) => {
          const next = { ...prev };
          delete next[manga.id];
          return next;
        });
      }
    },
    [
      extractTorboxCandidate,
      openInBrowser,
      setCurrentView,
      showErrorToast,
      showInfoToast,
      showSuccessToast,
    ],
  );

  const handleReadChapter = async (
    sourceId: string,
    contentId: string,
    chapter: PluginChapter,
    allChapters: PluginChapter[],
    contentTitle?: string,
    coverUrl?: string,
    description?: string,
  ) => {
    // Filter duplicates to make Next/Prev predictable
    const uniqueChapters = [];
    const seenNumbers = new Set();
    for (const c of allChapters) {
      if (c.number !== undefined) {
        if (!seenNumbers.has(c.number)) {
          seenNumbers.add(c.number);
          uniqueChapters.push(c);
        }
      } else {
        uniqueChapters.push(c);
      }
    }

    const expectedPath = `online-manga://${sourceId}/${contentId}`;
    const libBook = useLibraryStore
      .getState()
      .books.find((b) => b.file_path === expectedPath);

    setSource(sourceId);
    setContent(
      contentId,
      uniqueChapters,
      contentTitle,
      coverUrl,
      description,
      libBook?.id,
    );
    await setChapter(chapter.id);
    setCurrentView("online-manga-reader");
  };

  const mapMangaDexChapterToPlugin = useCallback(
    (chapter: MangaDexChapter): PluginChapter => ({
      id: chapter.id,
      title:
        chapter.title ||
        (chapter.chapter ? `Chapter ${chapter.chapter}` : "Chapter"),
      number: chapter.chapter ? Number(chapter.chapter) : undefined,
    }),
    [],
  );

  const mangaDexPluginChapters = useMemo(
    () => chapters.map(mapMangaDexChapterToPlugin),
    [chapters, mapMangaDexChapterToPlugin],
  );

  const unifiedChapters = useMemo((): UnifiedChapter[] => {
    // Gate on what is actually selected, not on which source is currently
    // "active": a manga opened from the library (e.g. a ToonGod series while
    // MangaDex is the active source) must still list chapters and offer
    // downloads. selectedManga / selectedPluginManga are mutually exclusive.
    if (selectedManga) {
      return chapters.map((c) => {
        const parsedVol = extractChapterVolume(c.volume, c.title, c.chapter);
        return {
          id: c.id,
          volume: parsedVol || c.volume || "None",
          chapter: c.chapter || "?",
          title: c.title || "",
          pages: c.pages,
          sourceType: "mangadex",
          originalChapter: c,
          date: c.publishAt
            ? new Date(c.publishAt).toLocaleDateString()
            : undefined,
        };
      });
    }
    if (selectedPluginManga) {
      return pluginChapters.map((c) => {
        const parsedVol = extractChapterVolume(
          c.volume ? String(c.volume) : undefined,
          c.title,
          c.number !== undefined ? String(c.number) : ""
        );
        const rawDate = c.uploadedAt || c.uploaded_at || c.date;
        return {
          id: c.id,
          volume: parsedVol || (c.volume ? String(c.volume) : "None"),
          chapter: c.number !== undefined ? String(c.number) : "?",
          title: c.title || "",
          pages: c.pages,
          sourceType: "plugin",
          originalChapter: c,
          date: rawDate ? new Date(rawDate).toLocaleDateString() : undefined,
        };
      });
    }
    return [];
  }, [
    chapters,
    pluginChapters,
    selectedManga,
    selectedPluginManga,
  ]);

  const handleReadUnifiedChapter = async (unifiedCh: UnifiedChapter) => {
    const selected = selectedManga || selectedPluginManga;
    const source = selectedManga ? 'mangadex' : selectedPluginManga?.extra?.librarySourceId ?? activePluginSourceId;
    if (navigator.onLine !== false && selected && typeof source === 'string' && useMangaFollowStore.getState().series[seriesKey(source, selected.id)]?.autoNext) {
      const next = nextChapter(unifiedChapters, unifiedCh);
      if (next && !importedChapters.current.has(next.id)) void handleDownloadChapters([next]);
    }
    const downloaded = importedChapters.current.get(unifiedCh.id);
    if (downloaded && await openImportedBook(downloaded)) return;
    if (unifiedCh.sourceType === "mangadex") {
      const pluginFormat = mapMangaDexChapterToPlugin(
        unifiedCh.originalChapter,
      );
      await handleReadChapter(
        "mangadex",
        selectedManga!.id,
        pluginFormat,
        mangaDexPluginChapters,
        selectedManga!.title,
      );
    } else {
      const effectiveSourceId =
        (selectedPluginManga!.extra as any)?.librarySourceId ??
        activePluginSourceId!;
      await handleReadChapter(
        effectiveSourceId,
        selectedPluginManga!.id,
        unifiedCh.originalChapter,
        pluginChapters,
        selectedPluginManga!.title,
      );
    }
  };

  const handleSaveToLibrary = async () => {
    const manga = selectedManga || selectedPluginManga;
    if (!manga || isSavingToLibrary) return;

    const isPlugin = !!selectedPluginManga;
    const effectiveSourceId = isPlugin
      ? ((selectedPluginManga!.extra as any)?.librarySourceId ??
        activePluginSourceId!)
      : "mangadex";

    const contentId = manga.id;
    const title = manga.title;
    const coverUrl = isPlugin
      ? selectedPluginManga!.coverUrl || selectedPluginManga!.cover_url
      : selectedManga!.coverUrl;
    const description = isPlugin
      ? selectedPluginManga!.summary || selectedPluginManga!.description
      : selectedManga!.description;

    setIsSavingToLibrary(true);
    try {
      const now = new Date().toISOString();
      const book: Book = {
        title,
        file_path: `online-manga://${effectiveSourceId}/${contentId}`,
        file_format: "online-manga",
        domain: "manga",
        added_date: now,
        modified_date: now,
        language: "en",
        is_favorite: false,
        cover_path: coverUrl,
        uuid: crypto.randomUUID(),
        notes: description || "",
      };

      try {
        await api.addBook(book);
      } catch (err) {
        if (!isErrorKind(err, "tombstoned") || !book.file_path) {
          throw err;
        }
        // Previously deleted: offer to forget the deletion and retry once.
        const importAnyway = await confirmTombstones([book.file_path]);
        if (!importAnyway) {
          return; // skipped — user declined
        }
        await api.clearTombstone(book.file_path);
        await api.addBook(book);
      }

      showSuccessToast(`"${title}" added to your library!`);

      // Refresh library in background
      const { useLibraryStore } = await import("@/store/libraryStore");
      void useLibraryStore.getState().loadInitialBooks();
    } catch (err) {
      showErrorToast(`Failed to add to library: ${getErrorMessage(err)}`);
    } finally {
      setIsSavingToLibrary(false);
    }
  };

  const handleCancelChapterDownload = useCallback(async (chapterId: string) => {
    const queue = useOnlineDownloadStore.getState();
    if (queue.downloads[chapterId]?.status === 'queued') {
      queue.finishChapterFailure(chapterId, 'Download cancelled.', true);
      setChapterDownloadStatus(prev => ({ ...prev, [chapterId]: 'cancelled' }));
      return;
    }
    try {
      await api.cancelMangaChapterDownload(chapterId);
    } catch {
      // Best-effort: the download may have already finished between render and click.
    }
  }, []);

  // Desktop cancel parity (F9 follow-up #4): DownloadQueuePanel is mounted
  // globally in GlobalDialogs with no prop channel, so while this view is
  // mounted expose the chapter-cancel capability through the shared queue UI
  // store. The panel only renders the affordance for pages-unit entries, so
  // book downloads (no backend cancel command) never see it.
  useEffect(() => {
    // api is a module import (stable), so this effect is mount-only.
    const register = useDownloadQueueUI.getState().setCancelTarget;
    register(handleCancelChapterDownload);
    return () => register(null);
  }, [handleCancelChapterDownload]);

  const handleDownloadChapters = async (selectedChapters: UnifiedChapter[], seriesMetadata?: any) => {
    const paths = importedChapters.current;
    if (selectedChapters.length === 1) {
      const path = paths.get(selectedChapters[0].id);
      if (path && await openImportedBook(path)) return;
      if (path) paths.delete(selectedChapters[0].id);
    }
    selectedChapters = selectedChapters.filter(({ id }) =>
      !paths.has(id) && !['downloading', 'queued', 'importing'].includes(useOnlineDownloadStore.getState().downloads[id]?.status ?? '')
    );
    if (selectedChapters.length === 0) return;
    const manga = selectedManga || selectedPluginManga;
    if (!manga) return;

    const isPlugin = !!selectedPluginManga;
    const effectiveSourceId = isPlugin
      ? ((selectedPluginManga!.extra as any)?.librarySourceId ??
        activePluginSourceId!)
      : "mangadex";
    const mangaTitle = manga.title;

    const byPath = new Map<string, string>();
    const pathsToImport: { path: string; chapter: string | null }[] = [];
    const downloadFailures: { chapter: string; reason: string }[] = [];
    showInfoToast(`Started downloading ${selectedChapters.length} chapters...`);

    const queue = useOnlineDownloadStore.getState();
    for (const ch of selectedChapters) {
      queue.setDownload(ch.id, {
        target_id: ch.id, title: mangaTitle + ' - ' + buildChapterDownloadTitle(ch),
        status: 'queued', unit: 'pages', managedImport: true, downloaded_bytes: 0, total_bytes: null,
      });
    }
    // Mark the whole batch as queued so the dock can show per-chapter status.
    setChapterDownloadStatus(prev => ({
      ...prev,
      ...Object.fromEntries(
        selectedChapters.map((ch) => [ch.id, "queued" as ChapterDownloadStatus]),
      ),
    }));

    // Chapter-level concurrency (slice F3): up to 2 chapters in parallel.
    // The backend bounds page-level concurrency (3 pages/chapter); together
    // this keeps the queue moving without flooding the source or the UI.
    const CONCURRENT_CHAPTERS = 2;
    let nextIndex = 0;
    const downloadWorker = async () => {
      while (true) {
        const myIndex = nextIndex++;
        if (myIndex >= selectedChapters.length) return;
        const ch = selectedChapters[myIndex];
        const i = myIndex + 1;
        const uniqueChapterTitle = buildChapterDownloadTitle(ch);
        const fullDisplayTitle = `${mangaTitle} - ${uniqueChapterTitle}`;
        try {
          const queued = useOnlineDownloadStore.getState().downloads[ch.id];
          if (queued?.status !== 'queued') continue;
          queue.setDownload(ch.id, { ...queued, title: fullDisplayTitle, status: 'downloading' });

          const initial = {
            chapterTitle: uniqueChapterTitle,
            progress: 0,
            total: 1,
            chapterIndex: i,
            totalChapters: selectedChapters.length,
          };
          activeChapterDownloads.current.set(ch.id, initial);
          setDownloadProgress(initial);
          if (paths === importedChapters.current) setChapterDownloadStatus((prev) => ({
            ...prev,
            [ch.id]: "downloading",
          }));
          const cbzPath = await invoke<string>("download_manga_chapter_as_cbz", {
            sourceId: effectiveSourceId,
            mangaTitle: mangaTitle,
            chapterId: ch.id,
            chapterTitle: uniqueChapterTitle,
          });
          byPath.set(cbzPath, ch.id);
          useOnlineDownloadStore.getState().setDownload(ch.id, {
            ...useOnlineDownloadStore.getState().downloads[ch.id],
            status: 'importing', managedImport: true,
          });
          pathsToImport.push({ path: cbzPath, chapter: ch.chapter !== '?' ? ch.chapter : null });
        } catch (err) {
          const reason = sourceMessage(err);
          const cancelled = reason.toLowerCase().includes('cancel');
          if (paths === importedChapters.current) setChapterDownloadStatus((prev) => ({ ...prev, [ch.id]: cancelled ? "cancelled" : "failed" }));
          useOnlineDownloadStore.getState().finishChapterFailure(ch.id, reason, cancelled);
          if (cancelled) {
            showInfoToast(`Chapter ${ch.chapter} cancelled`, 'Partial pages kept — download again to resume.');
          } else {
            downloadFailures.push({ chapter: String(ch.chapter), reason });
            showErrorToast(`Failed to download chapter ${ch.chapter}: ${reason}`);
          }
        } finally {
          activeChapterDownloads.current.delete(ch.id);
          setDownloadProgress(activeChapterDownloads.current.values().next().value ?? null);
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(CONCURRENT_CHAPTERS, selectedChapters.length) },
        () => downloadWorker(),
      ),
    );

    if (pathsToImport.length === 0) {
      if (downloadFailures.length > 0) {
        showErrorToast(
          `All ${downloadFailures.length} chapter download(s) failed`,
          downloadFailures[0].reason,
        );
      }
      return;
    }

    const finishImport = (path: string, error?: string) => {
      const id = byPath.get(path);
      if (!id) return;
      const queue = useOnlineDownloadStore.getState();
      if (!error) {
        paths.set(id, path);
        useMangaFollowStore.getState().remember({ sourceId: effectiveSourceId, contentId: manga.id, title: mangaTitle }, id, path);
      }
      if (paths === importedChapters.current) setChapterDownloadStatus(prev => ({ ...prev, [id]: error ? 'failed' : 'done' }));
      if (queue.downloads[id]) queue.setDownload(id, {
        ...queue.downloads[id], status: error ? 'error' : 'completed',
        error, libraryPath: error ? undefined : path,
      });
    };

    try {
      const isPlugin = !!selectedPluginManga;
      const coverUrl = isPlugin
        ? selectedPluginManga!.coverUrl || selectedPluginManga!.cover_url
        : selectedManga!.coverUrl;
      const description = isPlugin
        ? selectedPluginManga!.summary || selectedPluginManga!.description
        : selectedManga!.description;

      const result = await invoke<ImportResult>("import_online_manga_chapters", {
        pathsWithChapters: pathsToImport,
        seriesMetadata: {
          title: seriesMetadata?.title?.english || seriesMetadata?.title?.romaji || mangaTitle,
          anilistId: seriesMetadata?.id ? String(seriesMetadata.id) : null,
          coverUrl: coverUrl || null,
          description: description || seriesMetadata?.description || null,
        }
      });
      const added = new Set([...result.success, ...result.duplicates]);
      const failures = new Map(result.failed);
      for (const path of byPath.keys()) {
        finishImport(path, added.has(path) ? undefined : failures.get(path) || 'Chapter was not imported.');
      }
      const first = selectedChapters.map(ch => paths.get(ch.id))
        .find(path => path && added.has(path));
      const importedCount = added.size;
      const importFailedCount = pathsToImport.length - importedCount;
      const totalFailedCount = importFailedCount + downloadFailures.length;

      if (importedCount > 0) {
        const { useLibraryStore } = await import("@/store/libraryStore");
        void useLibraryStore.getState().loadInitialBooks();
      }

      if (totalFailedCount === 0 && first) {
        useToastStore.getState().addToast({
          title: importedCount === 1 ? 'Chapter in library' : `${importedCount} chapters in library`,
          description: mangaTitle, variant: 'success', duration: 6500,
          action: { label: 'Open', onClick: () => void openImportedBook(first) },
        });
      } else if (importedCount > 0) {
        showSuccessToast(
          `Imported ${importedCount} of ${importedCount + totalFailedCount} chapters`,
          `${totalFailedCount} failed to import — see below for details`,
        );
      } else {
        showErrorToast(
          `Failed to import any of the ${totalFailedCount} downloaded chapter${totalFailedCount === 1 ? "" : "s"}`,
          result.failed[0]?.[1] ?? downloadFailures[0]?.reason,
        );
      }

      // Surface the real per-file reason for every chapter that failed to import
      // (as opposed to one generic toast for the whole batch).
      for (const [path, reason] of result.failed) {
        const fileName = path.split(/[/\\]/).pop() ?? path;
        showErrorToast(`Failed to import ${fileName}`, reason);
      }
    } catch (err) {
      for (const path of byPath.keys()) finishImport(path, getErrorMessage(err));
      showErrorToast(`Failed to import chapters: ${getErrorMessage(err)}`);
    }
  };

  // Auto-fetch chapters if we navigated from the library and they haven't been fetched
  useEffect(() => {
    if (selectedManga && chapters.length === 0 && !chaptersLoading) {
      void handleViewChapters(selectedManga);
    }
  }, [selectedManga?.id]);

  useEffect(() => {
    if (
      selectedPluginManga &&
      pluginChapters.length === 0 &&
      !chaptersLoading
    ) {
      // handleViewPluginChapters will use extra.librarySourceId if present
      void handleViewPluginChapters(selectedPluginManga);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPluginManga?.id]);



  const downloadProgressToast = (isAndroid && downloadProgress) ? (
    <div className="fixed bottom-6 right-6 z-50 bg-card/95 backdrop-blur-2xl border border-border/60 rounded-2xl shadow-2xl p-5 w-80 animate-in fade-in slide-in-from-bottom-6 flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 text-primary animate-pulse" />
          <h4 className="font-semibold text-sm text-foreground truncate max-w-[180px]">
            {downloadProgress.totalChapters && downloadProgress.totalChapters > 1 
              ? `Downloading Chapters (${downloadProgress.chapterIndex}/${downloadProgress.totalChapters})`
              : 'Downloading Chapter'}
          </h4>
        </div>
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground shrink-0" />
      </div>
      
      {/* Chapter Title */}
      <AppTooltip content={downloadProgress.chapterTitle} side="bottom">
        <p className="text-xs text-muted-foreground truncate">
          {downloadProgress.chapterTitle}
        </p>
      </AppTooltip>

      {/* Progress Bar */}
      <div className="space-y-1.5">
        <div className="w-full bg-secondary rounded-full h-1.5 overflow-hidden">
          <div
            className="bg-primary h-full transition-all duration-300 rounded-full"
            style={{
              width: `${Math.max(2, (downloadProgress.progress / downloadProgress.total) * 100)}%`,
            }}
          />
        </div>
        <div className="flex justify-between items-center text-[10px] text-muted-foreground font-medium uppercase tracking-wider">
          <span>{Math.round((downloadProgress.progress / downloadProgress.total) * 100)}%</span>
          <span>{downloadProgress.progress} / {downloadProgress.total} pages</span>
        </div>
      </div>

    </div>
  ) : null;

  if (selectedManga || selectedPluginManga) {
    const isPlugin = !!selectedPluginManga;
    const title = isPlugin ? selectedPluginManga!.title : selectedManga!.title;
    const description = isPlugin
      ? selectedPluginManga!.summary || selectedPluginManga!.description
      : selectedManga!.description;
    const coverUrl = isPlugin
      ? selectedPluginManga!.coverUrl || selectedPluginManga!.cover_url
      : selectedManga!.coverUrl;
    const author = isPlugin ? undefined : selectedManga!.author;
    const status = isPlugin ? undefined : selectedManga!.status;
    const year = isPlugin ? undefined : selectedManga!.year;

    const sourceIdForLib = isPlugin
      ? ((selectedPluginManga!.extra as any)?.librarySourceId ??
        activePluginSourceId!)
      : "mangadex";
    const contentIdForLib = isPlugin
      ? selectedPluginManga!.id
      : selectedManga!.id;
    const expectedPath = `online-manga://${sourceIdForLib}/${contentIdForLib}`;
    const libraryBook = libraryBooks.find((b) => b.file_path === expectedPath);

    return (
      <div className="flex flex-col h-full bg-background relative">
        {downloadProgressToast}
        <OnlineMangaDetailView
          sourceId={sourceIdForLib}
          contentId={contentIdForLib}
          title={title}
          coverUrl={coverUrl}
          description={description}
          author={author}
          status={status}
          year={year}
          chaptersLoading={chaptersLoading}
          chaptersError={pluginError || (mangadexError ? sourceMessage(mangadexError) : null)}
          unifiedChapters={unifiedChapters}
          onBack={() => {
            detailRequest.current++;
            // clearSelection, not the individual setters: with the hardened
            // store actions, setSelectedManga(null) would leave a stale
            // plugin selection (and vice versa).
            setPluginError(null);
            setCfVerifyUrl(null);
            clearSelection();
          }}
          onReadChapter={handleReadUnifiedChapter}
          onSaveToLibrary={handleSaveToLibrary}
          isInLibrary={!!libraryBook}
          lastReadChapterId={lastReadChapterId}
          chapterDownloadStatus={chapterDownloadStatus}
          onDownloadChapter={(ch) => void handleDownloadChapters([ch])}
          onDownloadChapters={(chs) => void handleDownloadChapters(chs)}
          onDownloadAll={() => setDownloadOptionsOpen(true)}
          onRetryChapters={
            isPlugin
              ? () => void handleViewPluginChapters(selectedPluginManga!)
              : () => void handleViewChapters(selectedManga!)
          }
          onVerifyCf={
            isPlugin && needsCfVerification(pluginError)
              ? () => void handleManualCfVerify()
              : undefined
          }
          cfVerifying={cfVerifying}
        />

        {/* Uniform download options on Android; on desktop, queue lives in the top bar Downloads panel */}
        {isAndroid && !downloadProgress && unifiedChapters.length > 0 && (
          <MangaDownloadDock
            chapters={unifiedChapters}
            status={chapterDownloadStatus}
            onDownloadChapter={(ch) => void handleDownloadChapters([ch])}
            onCancelChapter={(ch) => void handleCancelChapterDownload(ch.id)}
            onDownloadAll={() => setDownloadOptionsOpen(true)}
          />
        )}
        <MangaDownloadOptionsDialog
          open={downloadOptionsOpen}
          onOpenChange={setDownloadOptionsOpen}
          title={title}
          chapters={unifiedChapters}
          onDownload={(chapters) => void handleDownloadChapters(chapters)}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-background relative">
      {/* Download Progress Toast Overlay */}
      {downloadProgressToast}
      {tombstoneDialog}

      {/* Cloudflare Bypass Popup on Desktop when Screen is Empty */}
      <Dialog
        open={showCfBypassPopup}
        onOpenChange={(open) => {
          if (!open) setCfPopupDismissed(true);
        }}
      >
        <DialogContent className="sm:max-w-[420px] w-[92vw] !p-0 overflow-hidden !border-none !bg-transparent shadow-none [&>button]:hidden">
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="relative w-full overflow-hidden rounded-3xl border border-border/80 text-card-foreground p-6 sm:p-7 shadow-2xl transition-colors text-center select-none"
            style={{ backgroundColor: "hsl(var(--card))" }}
          >
            {/* Close / Dismiss Button */}
            <button
              type="button"
              onClick={() => setCfPopupDismissed(true)}
              className="absolute top-4 right-4 p-2 rounded-full text-muted-foreground/70 hover:text-foreground hover:bg-muted/80 transition-colors cursor-pointer focus:outline-none"
              aria-label="Dismiss (Esc)"
              title="Dismiss (Esc)"
            >
              <X size={16} />
            </button>

            {/* Icon Badge */}
            <div className="relative mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 border border-primary/20 text-primary shadow-xs">
              <Shield className="h-7 w-7 text-primary stroke-[2.2]" />
              <div
                className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full border border-border shadow-xs text-primary"
                style={{ backgroundColor: "hsl(var(--card))" }}
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              </div>
            </div>

            {/* Status Pill */}
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-semibold tracking-wide bg-secondary text-secondary-foreground border border-border/80 mb-3 shadow-2xs">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-primary" />
              </span>
              <span className="uppercase tracking-wider text-[10px] font-mono">
                Cloudflare Protection
              </span>
            </div>

            {/* Title */}
            <h3 className="text-xl font-bold text-foreground tracking-tight mb-2">
              Bypassing Cloudflare...
            </h3>

            {/* Description */}
            <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed max-w-[320px] mx-auto mb-5">
              <span className="font-semibold text-foreground">
                {activeSource?.name || "MangaFire"}
              </span>{" "}
              requires verification. Solving in the background — manga will load automatically.
            </p>

            {/* Smooth Sweeping Indeterminate Progress Bar */}
            <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden relative mb-6 border border-border/40">
              <motion.div
                className="absolute top-0 bottom-0 rounded-full bg-primary"
                initial={{ left: "-40%", width: "40%" }}
                animate={{ left: ["-40%", "100%"] }}
                transition={{
                  repeat: Infinity,
                  duration: 1.6,
                  ease: [0.4, 0, 0.2, 1],
                }}
              />
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2.5">
              <Button
                type="button"
                onClick={handleManualCfVerify}
                disabled={cfVerifying}
                className="w-full h-10 rounded-xl font-semibold text-xs sm:text-sm bg-primary text-primary-foreground hover:bg-primary/90 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 shadow-sm"
              >
                {cfVerifying ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Opening verification window...</span>
                  </>
                ) : (
                  <>
                    <span>Verify in Browser</span>
                    <ExternalLink className="w-4 h-4 stroke-[2]" />
                  </>
                )}
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={() => setCfPopupDismissed(true)}
                className="w-full h-10 rounded-xl font-medium text-xs sm:text-sm border-border/80 hover:bg-muted text-muted-foreground hover:text-foreground active:scale-[0.98] transition-all cursor-pointer"
              >
                Wait in Background
              </Button>
            </div>

            <p className="text-[11px] text-muted-foreground/60 mt-3">
              Press Esc to dismiss and wait in background
            </p>
          </motion.div>
        </DialogContent>
      </Dialog>
      {/* ── Mobile Search Header ── */}
      <div className="md:hidden">
        <OnlineSearchHeader
          kind="manga"
          title="Online Manga"
          subtitle="Search and explore manga from online providers"
          searchValue={searchQuery}
          loading={displayLoading}
          disabled={!hasEnabledMangaSource}
          disabledMessage="No active manga source. Enable MangaDex in Settings → Online Sources."
          onSearchValueChange={scheduleSearch}
          onSubmit={() => {
            const q = searchQuery.trim();
            if (!q) return;
            void handleSearch(1, q);
          }}
          onMobileFilterClick={() => setMobileFilterOpen(true)}
        />
      </div>

      {/* ── Desktop Unified Compact Toolbar ── */}
      <div className="hidden md:flex items-center justify-between gap-4 lg:gap-6 px-6 lg:px-10 py-3.5 border-b border-border/50 bg-background/85 dark:bg-background/85 backdrop-blur-2xl sticky top-0 z-30 transition-colors shadow-xs">
        {/* Left: Source Selector Dropdown / Pill */}
        <div className="flex items-center gap-2 shrink-0">
          <OnlineSourceSelector 
            kind="manga" 
            variant="secondary" 
            className="h-11 px-5 bg-card/85 hover:bg-card text-foreground border border-border/60 hover:border-primary/40 rounded-full shadow-xs backdrop-blur-xl text-sm font-bold transition-all cursor-pointer gap-2.5" 
          />
        </div>

        {/* Center: Search Bar with Filters & Submit */}
        <div className="flex-1 max-w-2xl lg:max-w-3xl relative group">
          <div className="flex items-center bg-card/85 hover:bg-card focus-within:bg-card border border-border/60 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15 rounded-2xl p-1.5 transition-all duration-300 shadow-xs backdrop-blur-xl">
            <Search className="w-5 h-5 text-muted-foreground ml-3.5 shrink-0 transition-colors duration-300 group-focus-within:text-primary stroke-[2.2]" />
            <input
              value={searchQuery}
              onChange={(e) => scheduleSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const q = searchQuery.trim();
                  if (q) void handleSearch(1, q);
                }
              }}
              placeholder="Search manga by title or author..."
              className="w-full bg-transparent border-none outline-none text-sm md:text-base font-semibold text-foreground placeholder:text-muted-foreground/50 focus:ring-0 py-2 px-3.5 h-10 transition-all"
            />

            {searchQuery && (
              <AppTooltip content="Clear search" side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    scheduleSearch("");
                  }}
                  aria-label="Clear search"
                  className="p-1.5 text-muted-foreground hover:text-foreground rounded-lg hover:bg-accent transition-colors mr-1.5 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </AppTooltip>
            )}

            <div className="flex items-center gap-2 shrink-0 pr-1">
              <AppTooltip content="Filters" side="bottom">
                <button
                  type="button"
                  onClick={() => setMobileFilterOpen(true)}
                  aria-label="Filters"
                  className={cn(
                    "p-2.5 rounded-xl transition-all flex items-center justify-center cursor-pointer",
                    isAdvancedFilterActive
                      ? "bg-primary/20 text-primary hover:bg-primary/30 border border-primary/25 shadow-inner"
                      : "text-muted-foreground hover:text-foreground hover:bg-secondary/60 bg-transparent"
                  )}
                >
                  <Filter className="w-4 h-4 stroke-[2.2]" />
                </button>
              </AppTooltip>
              <button
                type="button"
                onClick={() => {
                  const q = searchQuery.trim();
                  if (q) void handleSearch(1, q);
                }}
                disabled={displayLoading || !searchQuery.trim()}
                className="px-5 py-2 text-sm rounded-xl bg-primary text-primary-foreground font-bold hover:bg-primary/90 disabled:opacity-40 transition-all shadow-xs shadow-primary/20 active:scale-95 cursor-pointer h-10"
              >
                Search
              </button>
            </div>
          </div>
        </div>

        {/* Right: Downloads Button */}
        <div className="flex items-center gap-2 shrink-0">
          <DownloadsButton />
        </div>
      </div>

      <div className="px-3 md:px-6 pt-1 md:pt-3 max-w-5xl mx-auto w-full">
        {(isAndroid || !isScreenEmpty || cfPopupDismissed) &&
          activeSource?.id === "mangafire" &&
          displayLoading &&
          !pluginError && (
          <div className="my-2.5 p-3 rounded-2xl bg-secondary border border-border flex items-center justify-between gap-3 text-foreground text-xs font-medium shadow-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 animate-spin shrink-0 text-primary" />
              <span className="truncate text-muted-foreground">
                Bypassing Cloudflare for <span className="font-semibold text-foreground">{activeSource?.name || "MangaFire"}</span> in background...
              </span>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-primary/10 text-primary border border-primary/20 px-2.5 py-0.5 rounded-full shrink-0">
              Cloudflare Active
            </span>
          </div>
        )}

        {mangadexError && (
          <div className="mt-3 p-3.5 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-sm font-medium shadow-xs">
            {sourceMessage(mangadexError)}
          </div>
        )}

        {pluginError && (
          <div className="mt-3 p-4 sm:p-5 rounded-2xl bg-card border border-border shadow-md text-foreground">
            {isCloudflareOrSourceBlocked ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2.5 font-semibold text-sm sm:text-base text-foreground">
                  <div className="w-8 h-8 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
                    <Shield className="w-4 h-4 stroke-[2.2]" />
                  </div>
                  <div>
                    <span className="text-foreground">Cloudflare Verification Required</span>
                    <p className="text-xs font-normal text-muted-foreground">
                      {activeSource?.name || "MangaFire"} is protected by Cloudflare Turnstile
                    </p>
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  {pluginError.toLowerCase().includes("timed out") ||
                  pluginError.toLowerCase().includes("timeout")
                    ? `The connection timed out while waiting for Cloudflare verification. Complete a quick verification in your browser to clear access.`
                    : pluginError}
                </p>

                {pluginError.includes("IPv6") && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 font-medium bg-amber-500/10 p-2.5 rounded-xl border border-amber-500/20">
                    💡 This network appears to lack IPv6 — Cloudflare verification needs it. Try a phone hotspot, enable IPv6 on your router, or use a VPN with IPv6.
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    size="sm"
                    onClick={handleManualCfVerify}
                    disabled={cfVerifying}
                    className="gap-2 font-medium bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {cfVerifying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ExternalLink className="w-3.5 h-3.5" />
                    )}
                    {cfVerifying ? "Verifying…" : "Verify in browser"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleRetryBrowse}
                    className="gap-2 font-medium border-border/80 hover:bg-muted text-foreground"
                  >
                    Retry
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      setNetDiagChecking(true);
                      setNetDiagError(null);
                      try {
                        const result = await invoke<NetIpv6Diagnostics>(
                          "network_ipv6_diagnostics",
                        );
                        setNetDiag(result);
                      } catch (err) {
                        console.warn("[CF] network check failed:", err);
                        setNetDiagError(getErrorMessage(err));
                      } finally {
                        setNetDiagChecking(false);
                      }
                    }}
                    disabled={netDiagChecking}
                    className="gap-2 text-muted-foreground hover:text-foreground"
                  >
                    {netDiagChecking && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    {netDiagChecking ? "Checking…" : "Check network"}
                  </Button>
                </div>

                {cfVerifyMsg && (
                  <p
                    className={cn(
                      "text-xs font-medium pt-1",
                      cfVerifyMsg.startsWith("Verification failed")
                        ? "text-amber-500"
                        : "text-green-600 dark:text-green-400",
                    )}
                  >
                    {cfVerifyMsg}
                  </p>
                )}

                {netDiagError && (
                  <p className="text-xs text-amber-500">
                    Network check failed: {netDiagError}
                  </p>
                )}

                {netDiag && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-1.5">
                    <p
                      className={cn(
                        "text-xs font-medium",
                        netDiag.attestationReachable
                          ? "text-green-600 dark:text-green-400"
                          : "text-amber-500",
                      )}
                    >
                      {!netDiag.hasGlobalIpv6
                        ? "No IPv6 detected — Cloudflare verification cannot complete on this network."
                        : netDiag.attestationReachable
                          ? "IPv6 OK — verification should work; try the Verify button."
                          : "IPv6 present, but Cloudflare's verification server is unreachable."}
                    </p>
                    {netDiag.suggestions.length > 0 && (
                      <ul className="list-disc pl-4 space-y-0.5">
                        {netDiag.suggestions.map((suggestion, i) => (
                          <li
                            key={i}
                            className="text-xs text-amber-500 opacity-90"
                          >
                            {suggestion}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div className="pt-2 flex flex-col gap-1 text-xs text-muted-foreground border-t border-border/50">
                  <p>After completing verification, content will refresh automatically.</p>
                  <p className="text-muted-foreground/80">
                    Alternative: switch to <strong>MangaDex</strong> for instant unrestricted access.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-destructive">{pluginError}</span>
                <Button variant="outline" size="sm" onClick={handleRetryBrowse}>Retry</Button>
              </div>
            )}
          </div>
        )}
      </div>

      <div
        className={cn(
          "flex-1 overflow-y-auto",
          isMobile ? "pb-28 p-3 pt-3 sm:p-6" : "p-6",
        )}
      >
        <div className="max-w-7xl mx-auto">
          {displayLoading && (
            <div className="py-8">
              <SkeletonGrid count={12} />
            </div>
          )}

          {!displayLoading &&
            hasVisibleSearched &&
            !isPluginMangaSource &&
            visibleResults.length === 0 &&
            hasEnabledMangaSource && (
              <div className="text-center py-12">
                <BookOpen className="w-16 h-16 mx-auto mb-4 text-muted-foreground opacity-50" />
                <p className="text-lg font-medium text-muted-foreground">
                  No manga found
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  Try a different search query
                </p>
              </div>
            )}

          {!displayLoading &&
            hasVisibleSearched &&
            isPluginMangaSource &&
            visiblePluginResults.length === 0 &&
            hasEnabledMangaSource && (
              <div className="text-center py-12">
                <BookOpen className="w-16 h-16 mx-auto mb-4 text-muted-foreground opacity-50" />
                <p className="text-lg font-medium text-muted-foreground">
                  No manga found
                </p>
                <p className="text-sm text-muted-foreground mt-1">
                  Try a different search query
                </p>
              </div>
            )}

          {!displayLoading && !hasVisibleSearched && hasEnabledMangaSource && (
            <div className="space-y-4">
              <MobileFilterSheet
                open={mobileFilterOpen}
                onOpenChange={setMobileFilterOpen}
                activeGenres={activeGenres}
                activeTypes={activeTypes}
                activeMode={activeMode}
                onApply={(g, t, m) => {
                  setActiveGenres(g);
                  setActiveTypes(t);
                  setActiveMode(m);
                }}
                onRandomClick={handleRandomClick}
              />

              <div className="flex flex-col xl:flex-row gap-8">
                {isAdvancedFilterActive ? (
                  <div className="flex-1 w-full flex flex-col items-center">
                    {isAdvancedBrowseLoading ? (
                      <div className="w-full">
                        <SkeletonGrid count={12} />
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 min-[480px]:grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 md:gap-6 w-full max-w-[1920px] pb-12">
                          {advancedBrowseResults.map((manga, i) => (
                          <div
                            key={`${manga.id}-${i}`}
                            className="animate-in fade-in slide-in-from-bottom-4 fill-mode-both"
                            style={{
                              animationDelay: `${i * 50}ms`,
                              animationDuration: "500ms",
                            }}
                          >
                            <ModernBookCard action="Chapters"
                              sourceId={activeSource?.id}
                              id={manga.id}
                              title={manga.title}
                              coverUrl={manga.coverUrl || ""}
                              author={manga.author}
                              onClick={() => {
                                if (isPluginMangaSource) {
                                  void handleViewPluginChapters({
                                    id: manga.id,
                                    title: manga.title,
                                    cover_url: manga.coverUrl || "",
                                    summary: manga.description,
                                  });
                                } else {
                                  void handleViewChapters(manga);
                                }
                              }}
                            />
                          </div>
                        ))}
                        {advancedBrowseResults.length === 0 && (
                          <div className="col-span-full text-center text-muted-foreground p-12 text-lg">
                            No manga found matching the selected filters.
                          </div>
                        )}
                      </div>
                      {/* Infinite Scroll Trigger */}
                      {hasMoreBrowseResults && advancedBrowseResults.length > 0 && (
                        <div ref={loadMoreRef} className="w-full py-8 flex justify-center">
                          <Loader2 className="w-8 h-8 animate-spin text-primary opacity-50" />
                        </div>
                      )}
                    </>
                  )}
                </div>
                ) : (
                  <div className="w-full flex flex-col min-w-0">
                    {/* Featured Hero Spotlight Banner */}
                    <HeroMangaBanner
                      items={toCarouselItems(browseData.popular)}
                      loading={browseLoading.popular}
                      onReadClick={handleCarouselItemClick}
                      sourceId={activeSource?.id || ''}
                    />

                    {/* Trending / Popular Rail */}
                    <MangaContentRow
                      title={isMangaDexEnabled ? "Trending This Week" : "Popular"}
                      icon={<Flame className="w-5 h-5 text-primary" />}
                      sourceId={activeSource?.id}
                      items={toCarouselItems(browseData.popular)}
                      loading={browseLoading.popular}
                      onItemClick={handleCarouselItemClick}
                      onViewAll={() => setActiveMode('popular')}
                    />

                    {/* Latest Updates Rail */}
                    <MangaContentRow
                      title="Latest Chapter Updates"
                      icon={<Clock className="w-5 h-5 text-primary" />}
                      sourceId={activeSource?.id}
                      items={toCarouselItems(browseData.latest)}
                      loading={browseLoading.latest}
                      onItemClick={handleCarouselItemClick}
                      onViewAll={() => setActiveMode('latest')}
                    />

                    {/* Top Rated Favorites Rail */}
                    <MangaContentRow
                      title="Top Rated & Community Favorites"
                      icon={<Trophy className="w-5 h-5 text-primary" />}
                      sourceId={activeSource?.id}
                      items={toCarouselItems(browseData["top-rated"])}
                      loading={browseLoading["top-rated"]}
                      onItemClick={handleCarouselItemClick}
                      onViewAll={() => setActiveMode('top-rated')}
                    />

                    {/* Staff Picks / Hidden Gems Rail */}
                    <MangaContentRow
                      title={isMangaDexEnabled ? "Staff Picks & Hidden Gems" : "Recently Added"}
                      icon={<Compass className="w-5 h-5 text-primary" />}
                      sourceId={activeSource?.id}
                      items={toCarouselItems(browseData.recent)}
                      loading={browseLoading.recent}
                      onItemClick={handleCarouselItemClick}
                      onViewAll={() => setActiveMode('recent')}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {!displayLoading &&
            visibleResults.length > 0 &&
            isMangaDexEnabled && (
              <div className="space-y-6">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    Found{" "}
                    <span className="font-medium text-foreground">
                      {visibleTotalResults.toLocaleString()}
                    </span>{" "}
                    results
                  </p>
                  {totalPages > 1 && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleSearch(visibleCurrentPage - 1)}
                        disabled={visibleCurrentPage === 1}
                      >
                        Previous
                      </Button>
                      <span className="text-sm text-muted-foreground">
                        Page {visibleCurrentPage} of {totalPages}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleSearch(visibleCurrentPage + 1)}
                        disabled={visibleCurrentPage === totalPages}
                      >
                        Next
                      </Button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 min-[480px]:grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 md:gap-6">
                  {visibleResults.map((manga) => (
                    <ModernBookCard action="Chapters"
                      key={manga.id}
                      sourceId="mangadex"
                      id={manga.id}
                      title={manga.title}
                      coverUrl={manga.coverUrl}
                      author={manga.author}
                      onClick={() => {
                        if (isPluginMangaSource) {
                          void handleViewPluginChapters({
                            id: manga.id,
                            title: manga.title,
                            cover_url: manga.coverUrl || "",
                            summary: manga.description,
                          });
                        } else {
                          void handleViewChapters(manga);
                        }
                      }}
                    />
                  ))}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-4">
                    <Button
                      variant="outline"
                      onClick={() => handleSearch(visibleCurrentPage - 1)}
                      disabled={visibleCurrentPage === 1}
                    >
                      Previous
                    </Button>
                    <span className="text-sm text-muted-foreground px-4">
                      Page {visibleCurrentPage} of {totalPages}
                    </span>
                    <Button
                      variant="outline"
                      onClick={() => handleSearch(visibleCurrentPage + 1)}
                      disabled={visibleCurrentPage === totalPages}
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            )}

          {!displayLoading &&
            visiblePluginResults.length > 0 &&
            isPluginMangaSource && (
              <div className="space-y-6">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    Found{" "}
                    <span className="font-medium text-foreground">
                      {(activePluginSourceId === "toontop" ? totalResults : visiblePluginResults.length).toLocaleString()}
                    </span>{" "}
                    results
                  </p>
                  {activePluginSourceId === "toontop" && totalResults > pluginPageSize && (
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" disabled={currentPage <= 1}
                        onClick={() => handleSearch(currentPage - 1)}>Previous</Button>
                      <span>Page {currentPage} of {Math.ceil(totalResults / pluginPageSize)}</span>
                      <Button variant="outline" size="sm" disabled={currentPage * pluginPageSize >= totalResults}
                        onClick={() => handleSearch(currentPage + 1)}>Next</Button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 min-[480px]:grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 md:gap-6">
                  {pluginResultWithTorboxSource.map(({ item: manga }) => (
                    <ModernBookCard action="Chapters"
                      key={manga.id}
                      sourceId={activeSource?.id}
                      id={manga.id}
                      title={manga.title}
                      coverUrl={manga.coverUrl || manga.cover_url}
                      author={manga.author}
                      onClick={() => handleViewPluginChapters(manga)}
                    />
                  ))}
                </div>
              </div>
            )}
        </div>
      </div>
    </div>
  );
}
