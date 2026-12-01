const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = readFileSync(resolve(__dirname, '../main/java/SafPlugin.kt'), 'utf8');
const script = source.match(/private val cloudflareReadinessScript = """([\s\S]*?)"""\.trimIndent\(\)/)[1];
function check(overrides = {}) {
  const state = {
    title: 'MangaFire - Read Manga Online', text: 'Publisher manga descriptions and latest updates. '.repeat(8),
    url: 'https://mangafire.to/home', status: 200, readyState: 'complete',
    selectors: ['main'], paths: ['/manga/test', '/genre/action'], challenge: false, widget: false, ...overrides,
  };
  const document = {
    title: state.title, body: {innerText: state.text}, readyState: state.readyState,
    querySelector: selector => selector.startsWith('#challenge-form') ? state.challenge :
      selector.split(', ').some(part => state.selectors.includes(part)),
    querySelectorAll: selector => selector === 'a[href]' ?
      state.paths.map(path => ({href: new URL(path, /^https?:/.test(state.url) ? state.url : 'https://mangafire.to/').href})) :
      (state.widget ? [{getClientRects: () => [1]}] : []),
  };
  return vm.runInNewContext(script, {
    document, location: {href: state.url, origin: new URL(state.url).origin}, URL,
    performance: {getEntriesByType: () => [{responseStatus: state.status}]},
  }).ready;
}
assert.equal(check(), true);
assert.equal(check({text: 'A story about a challenge. '.repeat(10)}), true);
const providerFixtures = [
  {title: 'ToonGod - Latest Webtoons', url: 'https://toongod.org/',
    selectors: ['.page-item-detail'], paths: ['/webtoons/series-one/', '/webtoons/series-two/']},
  {title: 'Toonily - Read Manhwa', url: 'https://toonily.com/',
    selectors: ['.c-tabs-item__content'], paths: ['/serie/series-one/', '/serie/series-two/']},
  {title: 'Royal Road - Fictions', url: 'https://www.royalroad.com/fictions',
    selectors: ['.fiction-list'], paths: ['/fiction/123/title', '/fiction/456/other-title']},
  {title: 'Scribble Hub - Series', url: 'https://www.scribblehub.com/',
    selectors: ['.fic_title'], paths: ['/series/123/title/', '/series/456/other-title/']},
  {title: 'Library Genesis', url: 'https://libgen.li/', selectors: ['#searchform input[name="req"]'], paths: []},
  {title: 'Library Genesis - Search', url: 'https://libgen.li/search.php?req=test', selectors: ['#tablelibgen'], paths: []},
  {title: "Anna's Archive", url: 'https://annas-archive.org/', selectors: ['form[action*="/search"] input[name="q"]'], paths: []},
  {title: "Anna's Archive - Record", url: 'https://annas-archive.org/md5/123', selectors: ['a[href*="/md5/"]'], paths: []},
];
for (const fixture of providerFixtures) {
  assert.equal(check(fixture), true, fixture.url);
  assert.equal(check({...fixture, challenge: true}), false, `challenge: ${fixture.url}`);
  assert.equal(check({...fixture, status: 503}), false, `HTTP error: ${fixture.url}`);
  assert.equal(check({...fixture, selectors: []}), false, `no publisher DOM: ${fixture.url}`);
}
for (const fixture of [
  {title: 'Just a moment...'}, {title: 'Attention Required!'},
  {title: 'New security screen', challenge: true}, {widget: true},
  {title: ''}, {text: ''}, {selectors: []}, {status: 403}, {status: 503},
  {title: 'Access denied'}, {readyState: 'loading'}, {url: 'about:blank'},
]) assert.equal(check(fixture), false, JSON.stringify(fixture));
// Native boundary/lifecycle checks complement the executable classifier fixtures.
const solver = source.split('fun solveCloudflare(invoke: Invoke)')[1].split('private val cloudflareReadinessScript')[0];
assert.match(solver, /getCookie\(url\)/);
assert.doesNotMatch(solver, /getCookie\(view\.url/);
assert.match(solver, /setView\(view\)/);
assert.match(solver, /setOnCancelListener/);
assert.match(solver, /removeCallbacksAndMessages\(null\)/);
assert.match(solver, /checkedGeneration == generation/);
assert.match(solver, /matchesSource\(state\.optString\("url"\)\)/);
assert.match(solver, /180000/);
assert.doesNotMatch(solver, /userAgentString\s*=/);
console.log('Cloudflare readiness and native boundary checks passed');
