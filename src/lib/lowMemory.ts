import { api } from '@/lib/tauri';

/**
 * Android low-memory handler (wired from MainActivity.onLowMemory via a
 * `shiori-low-memory` window event). Purges the largest cached structures so
 * the process survives OS memory pressure instead of being killed:
 * - processed chapter HTML (the biggest JS string: inlined CSS + rewritten
 *   shiori-epub:// resource URLs — images/fonts are not base64-inlined and
 *   load lazily through the custom protocol)
 * - proxied online image blob URLs (revoked)
 * - Rust renderer cache (open books' cached chapter strings)
 *
 * Lazy modules register once on load. Never import a reader to empty its
 * cache under memory pressure, especially when that reader was never opened.
 */
const purges = new Map<string, () => void>();

export function registerMemoryCache(name: string, clear: () => void): void {
  purges.set(name, clear);
}

export function initLowMemoryHandler(): () => void {
  const handler = () => {
    for (const clear of purges.values()) {
      try { clear(); } catch { /* Continue releasing other caches. */ }
    }
    api.clearRendererCache().catch(() => {
      // Cache clearing is best-effort under memory pressure.
    });
  };
  window.addEventListener('shiori-low-memory', handler);
  return () => window.removeEventListener('shiori-low-memory', handler);
}