import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { logger } from '@/lib/logger';
import { pluginApi } from '@/lib/pluginSources';
import { isAndroid } from '@/lib/tauri';
import { IS_STORE_BUILD } from '@/lib/storeConfig';

export type SourceKind = 'manga' | 'books';
export type SourceStatus = 'active' | 'planned';
export type DebridProviderPreference = 'auto' | 'torbox';

export interface SourceConfig {
  id: string;
  name: string;
  kind: SourceKind;
  enabled: boolean;
  description: string;
  status: SourceStatus;
  implemented: boolean;
  torboxCompatible?: boolean;
  capabilities?: ('torbox' | 'direct' | 'metadata')[];
  website?: string;
}

const SOURCE_STORE_VERSION = 11;

export const STORE_RESTRICTED_SOURCE_IDS = new Set<string>([
  'libgen',
  'annas-archive',
  'nyaa',
  'torrents-csv',
  'toongod',
  'toonily',
  'weebrook',
  'toontop',
  'manhwaread',
  'manhwahub',
  'mangafire',
  'mangadex',
]);

const MANDATORY_SOURCE_IDS = new Set<string>();

function isMandatorySource(sourceId: string): boolean {
  return MANDATORY_SOURCE_IDS.has(sourceId);
}

const ALL_DEFAULT_SOURCES: SourceConfig[] = [
  {
    id: 'mangadex',
    name: 'MangaDex',
    kind: 'manga',
    // MangaDex is the reliable Rust-API source on every platform.
    enabled: true,
    description: 'Official API with huge catalog - Most reliable manga source.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://mangadex.org',
  },
  {
    id: 'mangafire',
    name: 'MangaFire',
    kind: 'manga',
    // MangaFire scrapes via in-WebView JS evaluation; on Android that path
    // stalls on Cloudflare-challenged pages (WebView solver times out), so
    // it stays a desktop-only default. Users can enable it manually.
    enabled: !isAndroid,
    description: 'High quality manga source with large library.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://mangafire.to',
  },
  {
    id: 'manhwahub',
    name: 'ManhwaHub',
    kind: 'manga',
    enabled: false,
    description: 'Large library of manhwa titles.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://manhwahub.net',
  },
  {
    id: 'weebrook',
    name: 'Weebrook',
    kind: 'manga',
    enabled: true,
    description: 'Manhwa and webtoons from weebrook.com.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://weebrook.com',
  },
  {
    id: 'toongod',
    name: 'ToonGod',
    kind: 'manga',
    enabled: false,
    description: 'Webtoons and manhwa with high-quality scans.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://www.toongod.org',
  },
  {
    id: 'toonily',
    name: 'Toonily',
    kind: 'manga',
    enabled: false,
    description: 'Popular webtoons and manhwa in high quality.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://toonily.com',
  },
  {
    id: 'toontop',
    name: 'ToonTop',
    kind: 'manga',
    enabled: false,
    description: 'Fast updates for manhwa and webtoons.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://toontop.io',
  },
  {
    id: 'manhwaread',
    name: 'ManhwaRead',
    kind: 'manga',
    enabled: false,
    description: 'Large shelf of manhwa and webtoons.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct'],
    website: 'https://www.manhwaread.com',
  },
  {
    id: 'nyaa',
    name: 'Nyaa',
    kind: 'manga',
    enabled: false,
    description: 'Anime and manga torrent tracker for Torbox users.',
    status: 'active',
    implemented: true,
    torboxCompatible: true,
    capabilities: ['torbox'],
    website: 'https://nyaa.si',
  },

  {
    id: 'gutenberg',
    name: 'Project Gutenberg',
    kind: 'books',
    enabled: true,
    description: 'Public domain library offering thousands of free EPUB books.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct', 'metadata'],
    website: 'https://gutenberg.org',
  },
  {
    id: 'libgen',
    name: 'LibGen',
    kind: 'books',
    enabled: true,
    description: 'Online library offering access to millions of books.',
    status: 'active',
    implemented: true,
    torboxCompatible: false,
    capabilities: ['direct', 'metadata'],
    website: 'https://libgen.li',
  },
  {
    id: 'annas-archive',
    name: "Anna's Archive",
    kind: 'books',
    enabled: false,
    description: "Massive open library; requires a session cookie or Torbox for downloads. Enable if you use Anna's Archive.",
    status: 'active',
    implemented: true,
    torboxCompatible: true,
    capabilities: ['direct', 'torbox'],
    website: 'https://annas-archive.org',
  },
];

const DEFAULT_SOURCES: SourceConfig[] = IS_STORE_BUILD
  ? ALL_DEFAULT_SOURCES.filter((source) => !STORE_RESTRICTED_SOURCE_IDS.has(source.id))
  : ALL_DEFAULT_SOURCES;

const DEFAULT_SOURCE_IDS = new Set(DEFAULT_SOURCES.map((source) => source.id));

const DEFAULT_PRIMARY_SOURCE_BY_KIND: Record<SourceKind, string> = {
  books: 'gutenberg',
  manga: IS_STORE_BUILD ? '' : 'mangadex',
};

function mergeSources(persistedSources?: Partial<SourceConfig>[]): SourceConfig[] {
  if (!persistedSources || persistedSources.length === 0) {
    return DEFAULT_SOURCES;
  }

  const safePersisted = IS_STORE_BUILD
    ? persistedSources.filter((s) => s.id && !STORE_RESTRICTED_SOURCE_IDS.has(s.id))
    : persistedSources;

  return DEFAULT_SOURCES.map((source) => {
    const stored = safePersisted.find((item) => item.id === source.id);
    if (!stored) return source;

    return {
      ...source,
      enabled: source.implemented
        ? (isMandatorySource(source.id) ? true : Boolean(stored.enabled ?? source.enabled))
        : false,
    };
  });
}

function normalizePrimarySource(
  kind: SourceKind,
  sources: SourceConfig[],
  primaryByKind: Record<SourceKind, string>
): string {
  const preferred = sources.find(
    (source) =>
      source.kind === kind &&
      source.id === primaryByKind[kind] &&
      source.enabled &&
      source.implemented
  );

  if (preferred) return preferred.id;

  return (
    sources.find((source) => source.kind === kind && source.enabled && source.implemented)?.id ??
    DEFAULT_PRIMARY_SOURCE_BY_KIND[kind]
  );
}

interface SourceStore {
  sources: SourceConfig[];
  primarySourceByKind: Record<SourceKind, string>;
  preferredDebridProvider: DebridProviderPreference;
  getSourcesByKind: (kind: SourceKind) => SourceConfig[];
  getEnabledSourcesByKind: (kind: SourceKind) => SourceConfig[];
  getPrimarySource: (kind: SourceKind) => SourceConfig | undefined;
  isSourceEnabled: (id: string) => boolean;
  toggleSource: (id: string) => void;
  syncRegistrySources: () => Promise<void>;
  setPrimarySource: (kind: SourceKind, id: string) => void;
  setPreferredDebridProvider: (provider: DebridProviderPreference) => void;
}

export const useSourceStore = create<SourceStore>()(
  persist(
    (set, get) => ({
      sources: DEFAULT_SOURCES,
      primarySourceByKind: DEFAULT_PRIMARY_SOURCE_BY_KIND,
      preferredDebridProvider: 'auto',
      getSourcesByKind: (kind) => get().sources.filter((source) => source.kind === kind),
      getEnabledSourcesByKind: (kind) =>
        get().sources.filter((source) => source.kind === kind && source.enabled && source.implemented),
      getPrimarySource: (kind) => {
        const state = get();
        const preferredId = state.primarySourceByKind[kind];
        const preferredSource = state.sources.find(
          (source) =>
            source.kind === kind &&
            source.id === preferredId &&
            source.enabled &&
            source.implemented
        );

        if (preferredSource) return preferredSource;

        return state.sources.find(
          (source) => source.kind === kind && source.enabled && source.implemented
        );
      },
      isSourceEnabled: (id) => get().sources.find((source) => source.id === id)?.enabled ?? false,
      toggleSource: (id) => {
        const current = get().sources.find((source) => source.id === id);
        if (!current || !current.implemented || isMandatorySource(id)) return;
        const next = !current.enabled;

        set((state) => {
          const target = state.sources.find((source) => source.id === id);
          if (!target || !target.implemented || isMandatorySource(id)) return state;

          const nextSources = state.sources.map((source) =>
            source.id === id ? { ...source, enabled: !source.enabled } : source
          );

          const nextPrimary = { ...state.primarySourceByKind };
          const updatedTarget = nextSources.find((source) => source.id === id);

          if (!updatedTarget) {
            return { sources: nextSources, primarySourceByKind: nextPrimary };
          }

          const currentPrimary = nextPrimary[target.kind];
          const currentPrimaryIsValid = nextSources.some(
            (source) =>
              source.kind === target.kind &&
              source.id === currentPrimary &&
              source.enabled &&
              source.implemented
          );

          if (!currentPrimaryIsValid || (currentPrimary === updatedTarget.id && !updatedTarget.enabled)) {
            nextPrimary[target.kind] = normalizePrimarySource(target.kind, nextSources, nextPrimary);
          }

          return {
            sources: nextSources,
            primarySourceByKind: nextPrimary,
          };
        });

        // Fire-and-forget backend sync; revert the store flag on failure.
        pluginApi.setSourceEnabled(id, next).catch((err) => {
          console.warn('[source] enable sync failed', err);
          set((state) => {
            const target = state.sources.find((source) => source.id === id);
            if (!target || target.enabled === current.enabled) return state;
            return {
              sources: state.sources.map((source) =>
                source.id === id ? { ...source, enabled: current.enabled } : source
              ),
            };
          });
        });
      },
      setPrimarySource: (kind, id) =>
        set((state) => {
          const candidate = state.sources.find(
            (source) =>
              source.kind === kind &&
              source.id === id &&
              source.enabled &&
              source.implemented
          );

          if (!candidate) return state;

          return {
            primarySourceByKind: {
              ...state.primarySourceByKind,
              [kind]: id,
            },
          };
        }),
      setPreferredDebridProvider: (provider) =>
        set(() => ({
          preferredDebridProvider: provider,
        })),
      syncRegistrySources: async () => {
        let metas;
        try {
          metas = await pluginApi.listSources();
        } catch (err) {
          logger.warn('[source] registry sync failed', err);
          return;
        }

        const metaById = new Map(metas.map((meta) => [meta.id, meta]));

        // Keep known sources (fill metadata + mark implemented) and drop
        // uninstalled extension entries; bundled defaults are never removed.
        const nextSources = get().sources
          .map((source) => {
            const meta = metaById.get(source.id);
            if (!meta) {
              return DEFAULT_SOURCE_IDS.has(source.id) ? source : null;
            }
            const website = meta.baseUrl || meta.base_url;
            return {
              ...source,
              enabled: source.enabled,
              implemented: true,
              name: source.name || meta.name,
              website: source.website || website || undefined,
            };
          })
          .filter((source): source is SourceConfig => source !== null);

        // Append registry sources that are not present yet.
        for (const meta of metas) {
          if (IS_STORE_BUILD && STORE_RESTRICTED_SOURCE_IDS.has(meta.id)) continue;
          if (nextSources.some((source) => source.id === meta.id)) continue;
          const rawKind = (meta.contentType ?? meta.content_type ?? '').toLowerCase();
          const website = meta.baseUrl || meta.base_url;
          nextSources.push({
            id: meta.id,
            name: meta.name,
            kind: rawKind === 'manga' ? 'manga' : 'books',
            enabled: true,
            description: '',
            status: 'active',
            implemented: true,
            website: website || undefined,
          });
        }

        set({ sources: nextSources });

        await Promise.allSettled(
          nextSources
            .filter((source) => metaById.has(source.id))
            .map((source) => pluginApi.setSourceEnabled(source.id, source.enabled))
        );
      },

    }),
    {
      name: 'shiori-source-store',
      version: SOURCE_STORE_VERSION,
      migrate: (persistedState, version) => {
        const typedPersisted = (persistedState ?? {}) as Partial<SourceStore>;
        
        if (typeof version === 'number' && version < 8) {
          if (typedPersisted.sources) {
            typedPersisted.sources = typedPersisted.sources.map(s => ({ ...s, enabled: true }));
          }
        }

        if (typeof version === 'number' && version < 9 && !isAndroid) {
          const primary = typedPersisted.primarySourceByKind;
          if (primary && primary.manga === 'mangafire') {
            typedPersisted.primarySourceByKind = { ...primary, manga: 'mangadex' };
          }
        }

        const mergedSources = mergeSources(typedPersisted.sources as Partial<SourceConfig>[] | undefined);
        const mergedPrimary = {
          ...DEFAULT_PRIMARY_SOURCE_BY_KIND,
          ...(typedPersisted.primarySourceByKind ?? {}),
        } as Record<SourceKind, string>;

        return {
          ...typedPersisted,
          sources: mergedSources,
          primarySourceByKind: {
            books: normalizePrimarySource('books', mergedSources, mergedPrimary),
            manga: normalizePrimarySource('manga', mergedSources, mergedPrimary),
          },
          preferredDebridProvider: typedPersisted.preferredDebridProvider ?? 'auto',
        } as Partial<SourceStore>;
      },
      merge: (persistedState, currentState) => {
        const typedPersisted = (persistedState ?? {}) as Partial<SourceStore>;
        const mergedSources = mergeSources(typedPersisted.sources as Partial<SourceConfig>[] | undefined);
        const mergedPrimary = {
          ...DEFAULT_PRIMARY_SOURCE_BY_KIND,
          ...(typedPersisted.primarySourceByKind ?? {}),
        } as Record<SourceKind, string>;

        return {
          ...currentState,
          ...typedPersisted,
          sources: mergedSources,
          primarySourceByKind: {
            books: normalizePrimarySource('books', mergedSources, mergedPrimary),
            manga: normalizePrimarySource('manga', mergedSources, mergedPrimary),
          },
        } as SourceStore;
      },
    }
  )
);
