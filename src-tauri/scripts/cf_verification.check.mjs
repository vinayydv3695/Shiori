import assert from 'node:assert/strict';
import { browserCandidates, findSystemChrome, inspectDocument, verificationReady, relevantCookies, runSolver } from './cf_solver.mjs';

const target = 'https://toongod.org/';
function dom(title, text, selectors = []) {
  globalThis.document = { title, body: { innerText: text }, querySelectorAll: query =>
    selectors.some(selector => query.includes(selector)) ? [{ getClientRects: () => [1] }] : [] };
  return inspectDocument();
}
const ready = dom('ToonGod', 'Latest webtoons', ['.page-item-detail a[href]']);
assert(verificationReady(target, target, 200, ready));
assert(verificationReady(target, 'https://www.toongod.org/', 200, ready));
assert(!verificationReady(target, 'https://other.org/', 200, ready));
assert(!verificationReady(target, 'http://toongod.org/', 200, ready));
assert(!verificationReady(target, 'https://toongod.org:444/', 200, ready));
assert(!verificationReady(target, 'https://user@toongod.org/', 200, ready));
assert(!verificationReady(target, target, 403, ready));
assert(!verificationReady(target, target, 200, dom('Just a moment', 'Verify you are human', ['.page-item-detail a[href]'])));
assert(!verificationReady(target, target, 200, dom('Internal server error', 'x'.repeat(10000))));
assert(!verificationReady(target, target, 200, dom('Login', 'Sign in', ['.page-item-detail a[href]'])));
assert(!verificationReady(target, target, 200, dom('Blank', '')));
assert(verificationReady(target, target, 200,
  dom('ToonGod', 'Just a moment, she said. Checking your browser can wait.', ['.page-item-detail a[href]'])));
// Script/analytics markup does not enter innerText or visible challenge selectors.
document.scripts = [{ src: '/cdn-cgi/challenge-platform/analytics.js' }];
assert.equal(ready.challenge, false);
const cookie = { name: 'cf_clearance', value: 'secret', domain: '.toongod.org', expires: 200 };
assert.equal(relevantCookies([cookie], 'toongod.org', 100).length, 1);
for (const change of [{ domain: 'foreign.org' }, { domain: 'eviltoongod.org' }, { domain: 'toongod.org.evil.org' }, { expires: 99 }, { value: '' }])
  assert.equal(relevantCookies([{ ...cookie, ...change }], 'toongod.org', 100).length, 0);
const windows = browserCandidates('win32', { LOCALAPPDATA: 'C:\\Users\\User\\AppData\\Local' });
assert(windows.some(p => p.endsWith('Microsoft\\Edge\\Application\\msedge.exe')));
let lookup;
assert.equal(findSystemChrome('win32', {}, p => p === 'C:\\Chrome.exe', (command) => {
  lookup = command; return 'C:\\Chrome.exe\r\n';
}), 'C:\\Chrome.exe');
assert.equal(lookup, 'where.exe');

// Exercise production browser lifecycle: a cookie cannot bypass visible challenge evidence.
let closed = false;
const handlers = {};
const page = {
  on: (event, handler) => { handlers[event] = handler; }, mainFrame: () => page,
  url: () => target, isClosed: () => false,
  goto: async () => handlers.response({ request: () => ({ isNavigationRequest: () => true }), frame: () => page, url: () => target, status: () => 200 }),
  evaluate: async fn => fn === inspectDocument ? { ...ready, challenge: true } : 'Actual UA',
};
const context = { pages: () => [page], on() {}, cookies: async () => [cookie], close: async () => { closed = true; } };
await assert.rejects(runSolver(target, 1, '/tmp/shiori-cf-test', 1, { launchPersistentContext: async (_profile, options) => {
  assert.equal(options.headless, false); assert.equal(options.locale, undefined); assert.equal(options.timezoneId, undefined);
  return context;
} }), /timed out/);
assert(closed);
page.evaluate = async fn => fn === inspectDocument ? ready : 'Actual UA';
const result = await runSolver(target, 1000, '/tmp/shiori-cf-test', 1, { launchPersistentContext: async () => context });
assert.equal(result.user_agent, 'Actual UA');
assert.equal(result.cookies.length, 0); // Expired cookie does not leak, public page remains valid.
assert(verificationReady('https://www.royalroad.com/', 'https://www.royalroad.com/', 200,
  dom('Royal Road', 'Top Fictions', ['a[href*="/fiction/"]'])));
assert(verificationReady('https://www.scribblehub.com/', 'https://www.scribblehub.com/', 200,
  dom('Scribble Hub', 'Series Finder', ['.wi_fic_wrap'])));
assert(verificationReady('https://libgen.li/', 'https://libgen.li/', 200,
  dom('Library Genesis', 'Search', ['#tablelibgen'])));
delete globalThis.document;
console.log('CF verification assertions passed');
