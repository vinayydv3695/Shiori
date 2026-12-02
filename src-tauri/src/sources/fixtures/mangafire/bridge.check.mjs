// Execute the production bridge; inject only the dynamic module loader for Node's VM.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const rust = readFileSync(new URL('../../mangafire.rs', import.meta.url), 'utf8');
const fixture = JSON.parse(readFileSync(new URL('./current-api.json', import.meta.url), 'utf8'));
const bridge = rust.match(/const MF_CLIENT_BRIDGE_JS: &str = r#"([\s\S]*?)"#;/)?.[1];
assert.ok(bridge, 'production bridge extracted');
assert.equal(bridge.includes('extendClient'), false);
new vm.Script(bridge);
const script = new vm.Script(bridge.replaceAll('await import(', 'await __import('));
const main = 'https://s.mfcdn.nl/build/mf24/assets/main-current.js';
let apiResponse = fixture.search;
let status = 200;
let signed = false;
let lastRequest;
let responseHooks = 0;
let errorHooks = 0;
let expireOnce = false;
let apiCalls = 0;
let encryptedMode = false;
const serialize = request => {
  const url = new URL(request.baseURL + request.url, 'https://mangafire.to');
  for (const [key, value] of Object.entries(request.params)) url.searchParams.set(key, value);
  return url.pathname + url.search;
};
const context = vm.createContext({
  URL, URLSearchParams, TextDecoder, TextEncoder, ArrayBuffer,
  location: { origin: 'https://mangafire.to', href: 'https://mangafire.to/browse' },
  document: { querySelectorAll: () => [{ src: main }] },
  __config: {}, __build: 'current',
  __import: async url => {
    assert.ok(url.startsWith('https://s.mfcdn.nl/build/mf24/assets/'));
    assert.ok(url.endsWith('/polyfill-current.js'));
    return {
      a: async (request, getUri) => {
        assert.ok(getUri(request).startsWith('/api/v2/'));
        assert.equal(request.headers.Accept, 'application/json');
        if (encryptedMode) request.responseType = 'arraybuffer';
        signed = true;
        return request;
      },
      r: response => {
        responseHooks++;
        if (response?.data instanceof ArrayBuffer) {
          const decoded = new TextDecoder().decode(response.data);
          // Simulated XOR cipher (reverse of fetch encoder below) -> JSON
          const unmasked = [...decoded].map(c => String.fromCharCode(c.charCodeAt(0) ^ 7)).join('');
          response.data = JSON.parse(unmasked);
        }
      },
      i: () => { errorHooks++; }, o: () => { errorHooks++; },
      s: class extends Error {
        constructor(message, code, config, request, response) {
          super(message); this.response = response;
        }
      },
      c: { create: options => {
      assert.equal(options.withCredentials, true);
      let interceptor;
      let onSuccess, onError;
      return {
        getUri: serialize,
        interceptors: {
          request: {use: callback => { interceptor = callback; }},
          response: {use: (success, error) => { onSuccess = success; onError = error; }}
        },
        get: async (url, config) => options.adapter(await interceptor({
          ...options, ...config, url, method: 'get', headers: {...options.headers}
        })).then(onSuccess, onError)
      };
    } } };
  },
  fetch: async (url, options) => {
    if (String(url) === main) return { ok: true, text: async () => 'import{a as j,c as ee}from"./polyfill-current.js";' };
    assert.ok(signed, 'public module signer ran before API request');
    signed = false;
    assert.equal(options.credentials, 'include');
    apiCalls++;
    lastRequest = new URL(url);
    if (expireOnce) {
      expireOnce = false;
      return {ok: false, status: 401, headers: new Map(), text: async () => '{"code":"token_expired"}'};
    }
    const raw = typeof apiResponse === 'string' ? apiResponse : JSON.stringify(apiResponse);
    if (encryptedMode) {
      const masked = [...raw].map(c => String.fromCharCode(c.charCodeAt(0) ^ 7)).join('');
      const buf = new TextEncoder().encode(masked).buffer;
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: new Map([['x-enc', '1'], ['content-type', 'application/octet-stream']]),
        arrayBuffer: async () => buf,
      };
    }
    return { ok: status >= 200 && status < 300, status, headers: new Map(),
      text: async () => raw };
  }
});
context.window = context;
script.runInContext(context);
assert.equal(context.extendClient, undefined);
context.myAxios = {get: () => { throw new Error('stale legacy client must not be used'); }};
await context.__shioriResolveClient();
for (const name of ['browse', 'search', 'details', 'chapters', 'pages']) {
  apiResponse = fixture[name];
  const response = await context.myAxios.get(fixture.routes[name]);
  assert.deepEqual(JSON.parse(JSON.stringify(response.data)), apiResponse);
  assert.equal(lastRequest.pathname, new URL(fixture.routes[name], context.location.origin).pathname);
}
apiResponse = fixture.search;
await context.myAxios.get('/api/v2/titles?types[]=manga&types[]=manhwa', {params: {keyword: 'a & b'}});
assert.deepEqual(lastRequest.searchParams.getAll('types[]'), ['manga', 'manhwa']);
assert.equal(lastRequest.searchParams.get('keyword'), 'a & b');
const beforeRetry = apiCalls;
const beforeErrorHooks = errorHooks;
expireOnce = true;
await context.myAxios.get(fixture.routes.search);
assert.equal(apiCalls - beforeRetry, 2, 'retry exactly once after official token error hooks');
assert.equal(errorHooks - beforeErrorHooks, 2);
assert.ok(responseHooks >= 7, 'official response/token hook invoked');
for (const bad of ['https://attacker.example/api/v2/titles', '/api/titles', '/api/v2/../titles'])
  await assert.rejects(context.myAxios.get(bad), /Unexpected MangaFire API URL/);
status = 403;
apiResponse = {message: 'Forbidden'};
await assert.rejects(context.myAxios.get(fixture.routes.search), error => /HTTP 403/.test(error.message) && !/Cloudflare/.test(error.message));
apiResponse = '<html>Just a moment /cdn-cgi/challenge-platform</html>';
await assert.rejects(context.myAxios.get(fixture.routes.search), /Cloudflare verification required/);
status = 200;
apiResponse = '<html>Application changed</html>';
await assert.rejects(context.myAxios.get(fixture.routes.search), /API contract changed: expected JSON/);
status = 500;
await assert.rejects(context.myAxios.get(fixture.routes.search), /HTTP 500/);
status = 401;
apiResponse = {code: 'token_expired'};
const beforePersistentExpiry = apiCalls;
await assert.rejects(context.myAxios.get(fixture.routes.search), /session expired/);
assert.equal(apiCalls - beforePersistentExpiry, 2, 'persistent expiry does not loop');
status = 200;
apiResponse = fixture.browse;
encryptedMode = true;
const encryptedResponse = await context.myAxios.get(fixture.routes.browse);
assert.deepEqual(JSON.parse(JSON.stringify(encryptedResponse.data)), fixture.browse);
encryptedMode = false;
context.myAxios = undefined;
context.__config = undefined;
await assert.rejects(context.__shioriResolveClient(), /API bootstrap unsupported/);
context.location.origin = 'https://unexpected.example';
await assert.rejects(context.__shioriResolveClient(), /Unexpected MangaFire origin/);
console.log('mangafire production mf24/v2 bridge passed (no extendClient)');
