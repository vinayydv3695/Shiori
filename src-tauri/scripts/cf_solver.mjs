#!/usr/bin/env node
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

export function browserCandidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') return [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.ProgramFiles, env['ProgramFiles(x86)']]
    .filter(Boolean).flatMap(root => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe',
      'BraveSoftware/Brave-Browser/Application/brave.exe'].map(file => path.win32.join(root, file)));
  return ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/google-chrome-beta',
    '/opt/google/chrome/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/usr/bin/brave-browser', '/usr/bin/brave-browser-stable', '/usr/bin/brave', '/usr/bin/brave-origin-beta',
    '/opt/brave.com/brave/brave', '/snap/bin/brave',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'];
}

export function findSystemChrome(platform = process.platform, env = process.env, exists = existsSync, execute = execFileSync) {
  const installed = browserCandidates(platform, env).find(exists);
  if (installed) return installed;
  for (const command of platform === 'win32' ? ['chrome.exe', 'msedge.exe', 'brave.exe']
    : ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'brave-browser', 'brave']) {
    try {
      const found = execute(platform === 'win32' ? 'where.exe' : 'which', [command],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/).find(exists);
      if (found) return found;
    } catch { /* Try the next installed browser. */ }
  }
  return undefined;
}

const canonicalHost = host => host.toLowerCase().replace(/^www\./, '');
export function sameSource(url, target) {
  try {
    const parsed = new URL(url);
    const source = new URL(target);
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.protocol === source.protocol &&
      parsed.port === source.port && !parsed.username && !parsed.password &&
      canonicalHost(parsed.hostname) === canonicalHost(source.hostname);
  } catch { return false; }
}

export function relevantCookies(cookies, host, now = Date.now() / 1000) {
  return cookies.filter(c => {
    const domain = c.domain.toLowerCase().replace(/^\./, '');
    const source = canonicalHost(host);
    return (domain === source || domain === `www.${source}`) &&
      typeof c.value === 'string' && c.value.trim().length > 0 &&
      (c.expires === -1 || c.expires === 0 || c.expires > now);
  });
}

// Runs in the visible browser; script tags mentioning Cloudflare are not challenge evidence.
export function inspectDocument() {
  const text = (document.body?.innerText || '').trim();
  const heading = document.title.trim();
  const visible = selector => [...document.querySelectorAll(selector)].some(el => el.getClientRects().length > 0);
  const challenge = /^(just a moment|checking your browser|verify you are human|performing security verification|enable javascript and cookies to continue)(?:[.!\s]*|[.!\s]*\|\s*cloudflare)$/i.test(heading) ||
    visible('#challenge-running, #challenge-stage, form#challenge-form');
  const error = /access denied|attention required|internal server error|bad gateway|service unavailable|this site can.t be reached|error\s*(?:403|404|500|502|503|520|521|522|523|524)\b/i.test(heading) ||
    visible('#cf-error-details, .cf-error-details') || /^(sign in|log in|login)\b/i.test(document.title);
  const toonReady = visible('.page-item-detail a[href], .c-tabs-item__content a[href], .c-page__content .post-title a[href], .profile-manga .post-title, .reading-content img, .listing-chapters_wrap a[href]');
  const genericReady = visible('main a[href], article a[href], .page-item-detail a[href], .c-tabs-item__content a[href], .manga-list a[href], .manga-detail, .reading-content img, .fiction-list-item, .fiction-list, .fic-header, .chapter-content, a[href*="/fiction/"], .fic_title, .search_main_box, .wi_fic_wrap, #chp_raw, a[href*="/series/"], #searchform input[name="req"], #tablelibgen, form[action*="/search"] input[name="q"], a[href*="/md5/"]');
  return { challenge, error, nonblank: text.length > 0, toonReady, genericReady };
}

export function verificationReady(target, current, status, evidence) {
  const toon = /(^|\.)toongod\./i.test(new URL(target).hostname);
  return sameSource(current, target) && status >= 200 && status < 300 &&
    !evidence.challenge && !evidence.error && evidence.nonblank && (toon ? evidence.toonReady : evidence.genericReady);
}

function transformCookies(cookies) {
  return cookies.map(c => ({ name: c.name, value: c.value, domain: c.domain.replace(/^\./, ''),
    path: c.path || '/', expires: c.expires > 0 ? Math.floor(c.expires) : 0,
    http_only: c.httpOnly || false, secure: c.secure || false, same_site: c.sameSite || null }));
}

export async function runSolver(target, timeoutMs, profileRoot, navTimeoutMs = 30000, browserType = chromium) {
  const host = new URL(target).hostname;
  const profile = path.join(profileRoot || path.join(process.env.LOCALAPPDATA || tmpdir(), 'shiori-cf-profiles'), host.replace(/[^a-z0-9.-]/gi, '_'));
  let context;
  try {
    try {
      context = await browserType.launchPersistentContext(profile, {
        headless: false, executablePath: findSystemChrome(), viewport: null, timeout: Math.min(30000, timeoutMs),
      });
    } catch {
      throw new Error('Could not open the dedicated verification profile. Close any other Shiori verification window for this host and check browser installation/profile permissions.');
    }
    const page = context.pages()[0] || await context.newPage();
    let closed = false;
    context.on('close', () => { closed = true; });
    page.on('close', () => { closed = true; });
    let navigation = { url: '', status: 0 };
    page.on('response', response => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) navigation = { url: response.url(), status: response.status() };
    });
    page.on('requestfailed', request => {
      if (request.isNavigationRequest() || /\/cdn-cgi\/challenge-platform\//.test(request.url()))
        console.error('[solver] Navigation or challenge request failed. Check connectivity/browser diagnostics; server policy may still reject this browser.');
    });
    const deadline = Date.now() + timeoutMs;
    console.error('[solver] Visible browser open. Complete verification manually; close the window to cancel.');
    try { await page.goto(target, { waitUntil: 'domcontentloaded', timeout: Math.min(navTimeoutMs, timeoutMs) }); }
    catch { console.error('[solver] Initial navigation did not complete. Waiting for a successful source-page navigation.'); }
    let lastLog = 0;
    while (Date.now() < deadline) {
      if (closed || page.isClosed()) throw new Error('Verification cancelled: browser window was closed.');
      try {
        const evidence = await page.evaluate(inspectDocument);
        if (navigation.url === page.url() && verificationReady(target, page.url(), navigation.status, evidence)) {
          const cookies = relevantCookies(await context.cookies(), host);
          const user_agent = await page.evaluate(() => navigator.userAgent);
          if (!user_agent) throw new Error('Browser returned no User-Agent.');
          return { cookies: transformCookies(cookies), user_agent, final_url: page.url() };
        }
        if (Date.now() - lastLog > 5000) {
          lastLog = Date.now();
          console.error(evidence.challenge ? '[solver] Challenge still visible; waiting for manual completion.' : '[solver] Waiting for a successful source page with recognizable content.');
        }
      } catch (error) {
        if (closed || page.isClosed()) throw new Error('Verification cancelled: browser window was closed.');
        // Manual navigation can replace the JavaScript execution context.
        if (!/execution context|navigation|target.*closed/i.test(error.message)) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('Verification timed out without a confirmed source page. A cookie alone is not proof; server policy may still reject this browser.');
  } finally { await context?.close().catch(() => {}); }
}

async function main() {
  const [, , target, mode, seconds = '150', profileRoot, navSeconds = '30'] = process.argv;
  try {
    const url = new URL(target);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || mode !== 'visible' ||
      !Number.isFinite(Number(seconds)) || Number(seconds) <= 0 || !Number.isFinite(Number(navSeconds)) || Number(navSeconds) <= 0)
      throw new Error('Invalid arguments: expected an HTTP(S) URL, visible mode, and positive timeouts.');
    console.log(JSON.stringify(await runSolver(target, Number(seconds) * 1000, profileRoot, Number(navSeconds) * 1000)));
  } catch (error) {
    // Playwright errors may contain URL query tokens; never relay them verbatim.
    const safe = /^(Verification |Could not open|Invalid arguments|Browser returned)/.test(error.message);
    console.error(`[solver] ${safe ? error.message : 'Verification failed. Check the browser installation and visible window.'}`);
    process.exitCode = 1;
  }
}
if (process.argv[1] === 'dummy_pad' || (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)) await main();
