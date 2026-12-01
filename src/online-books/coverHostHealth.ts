import { invoke } from '@tauri-apps/api/core';

const HOST_COOLDOWN_MS = 5 * 60 * 1000;
const FAILURE_THRESHOLD = 3;
const STORAGE_PREFIX = 'shiori:cover-host-cooldown:';
const PROBE_REQUIRED_HOSTS = new Set(['www.gutenberg.org', 'gutenberg.org']);

interface HostHealthState {
  consecutiveFailures: number;
  cooldownUntil: number;
}

const hostStates = new Map<string, HostHealthState>();
const verifiedHosts = new Set<string>();
const inFlightProbes = new Map<string, Promise<boolean>>();

const COVER_SOURCE_MATCHERS: ReadonlyArray<[string, string]> = [
  ['mangadex', 'mangadex'],
  ['mfcdn', 'mangafire'],
  ['mangafire', 'mangafire'],
  ['manhwaread', 'manhwaread'],
  ['toongod', 'toongod'],
  ['toonily', 'toonily'],
  ['toontop', 'toontop'],
  ['weebrook', 'weebrook'],
  ['manhwahub', 'manhwahub'],
  ['libgen', 'libgen'],
  ['gutenberg', 'gutenberg'],
  ['annas-archive', 'annas-archive'],
  ['royalroad', 'royalroad'],
  ['scribblehub', 'scribblehub'],
];

export function inferCoverSourceId(coverUrl: string): string | null {
  const lower = coverUrl.toLowerCase();
  for (const [needle, sourceId] of COVER_SOURCE_MATCHERS) {
    if (lower.includes(needle)) {
      return sourceId;
    }
  }
  return null;
}

export function hasRealTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return ('__TAURI__' in win || '__TAURI_INTERNALS__' in win) && !win.__TAURI_IS_MOCK__;
}

function extractTargetHostname(rawUrl?: string | null): string | null {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'shiori-proxy:' || parsed.pathname.includes('shiori-proxy')) {
      const inner = parsed.searchParams.get('url');
      if (inner) return extractTargetHostname(inner);
    }
    return parsed.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function readPersistedCooldown(host: string): number {
  try {
    const raw = sessionStorage.getItem(`${STORAGE_PREFIX}${host}`);
    if (!raw) return 0;
    const until = Number(raw);
    if (Number.isFinite(until) && until > Date.now()) {
      return until;
    }
    sessionStorage.removeItem(`${STORAGE_PREFIX}${host}`);
  } catch {
    // Ignore restricted storage environments.
  }
  return 0;
}

function writePersistedCooldown(host: string, until: number): void {
  try {
    if (until > Date.now()) {
      sessionStorage.setItem(`${STORAGE_PREFIX}${host}`, String(until));
    } else {
      sessionStorage.removeItem(`${STORAGE_PREFIX}${host}`);
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

function getOrLoadState(host: string): HostHealthState {
  let state = hostStates.get(host);
  if (!state) {
    state = {
      consecutiveFailures: 0,
      cooldownUntil: readPersistedCooldown(host),
    };
    hostStates.set(host, state);
  }
  return state;
}

export function isCoverHostCoolingDown(url?: string | null): boolean {
  const host = extractTargetHostname(url);
  if (!host) return false;
  const state = getOrLoadState(host);
  if (state.cooldownUntil > Date.now()) {
    return true;
  }
  if (state.cooldownUntil !== 0) {
    state.cooldownUntil = 0;
    writePersistedCooldown(host, 0);
  }
  return false;
}

export function recordCoverHostSuccess(url?: string | null): void {
  const host = extractTargetHostname(url);
  if (!host) return;
  verifiedHosts.add(host);
  const state = getOrLoadState(host);
  state.consecutiveFailures = 0;
  state.cooldownUntil = 0;
  writePersistedCooldown(host, 0);
}

export function recordCoverHostFailure(url?: string | null, immediateCooldown = false): void {
  const host = extractTargetHostname(url);
  if (!host) return;
  const state = getOrLoadState(host);
  state.consecutiveFailures += 1;
  const threshold = immediateCooldown ? 1 : FAILURE_THRESHOLD;
  if (state.consecutiveFailures >= threshold) {
    verifiedHosts.delete(host);
    state.cooldownUntil = Date.now() + HOST_COOLDOWN_MS;
    writePersistedCooldown(host, state.cooldownUntil);
  }
}

export function requiresColdHostProbe(url?: string | null): boolean {
  const host = extractTargetHostname(url);
  if (!host || !PROBE_REQUIRED_HOSTS.has(host)) {
    return false;
  }
  if (verifiedHosts.has(host)) {
    return false;
  }
  if (isCoverHostCoolingDown(url)) {
    return false;
  }
  return hasRealTauriRuntime();
}

export async function ensureCoverHostReady(url?: string | null): Promise<boolean> {
  const host = extractTargetHostname(url);
  if (!host) return true;
  if (isCoverHostCoolingDown(url)) return false;
  if (!requiresColdHostProbe(url) || !url) return true;

  const existing = inFlightProbes.get(host);
  if (existing) return existing;

  const probePromise = (async () => {
    try {
      const ok = await invoke<boolean>('probe_cover_host', { url });
      if (ok) {
        recordCoverHostSuccess(url);
        return true;
      }
      recordCoverHostFailure(url, true);
      return false;
    } catch {
      // Fall back cleanly if running against an older backend without probe_cover_host.
      verifiedHosts.add(host);
      return true;
    } finally {
      inFlightProbes.delete(host);
    }
  })();

  inFlightProbes.set(host, probePromise);
  return probePromise;
}

export function resetCoverHostHealthForTests(): void {
  hostStates.clear();
  verifiedHosts.clear();
  inFlightProbes.clear();
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        sessionStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore in tests without sessionStorage.
  }
}
