const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const script = fs.readFileSync('data-prefetch.js', 'utf8');
const client = fs.readFileSync('supabase-client.js', 'utf8');

const SHARED_HEADER_PAGES = [
  'index.html', 'gallery.html', 'artwork.html',
  'profile.html', 'upload.html', 'docs-protocol.html', 'admin.html'
];

function run(pathname, search, storage = {}, runtime = {}) {
  const calls = [];
  const win = {
    ...runtime,
    location: { pathname, search },
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null) }
  };
  const fetchStub = (url, init) => {
    calls.push({ url, init });
    return { catch() { return this; } };
  };
  new Function('window', 'fetch', 'URLSearchParams', 'localStorage', 'Map', script)(
    win, fetchStub, URLSearchParams, win.localStorage, Map
  );
  return { calls, api: win.ArtSoulPrefetch };
}

const MIXED = '0x6EC8C121043357aC231E36D403EdAbf90AE6989B';

test('a delayed head start leaves reads to the data client and preserves an earlier handoff', () => {
  for (const path of ['/', '/gallery', '/profile', '/artwork/7']) {
    const late = run(path, '', { artsoul_wallet: MIXED }, { ArtSoulDB: {} });
    assert.deepEqual(late.calls, []);
    assert.equal(late.api, undefined);
  }
  const earlier = { take() {} };
  const repeated = run('/', '', {}, { ArtSoulPrefetch: earlier });
  assert.deepEqual(repeated.calls, []);
  assert.equal(repeated.api, earlier);
});

test('a profile starts its identity and gallery requests from the head', () => {
  // Measured on the apex, iPhone viewport, 6x CPU slowdown: the document is
  // interactive at 674 ms but the modules finish at 3276 ms, and the content
  // request was not issued until 3410 ms because it waited for them. The
  // network sat idle for 2.7 seconds of blank screen.
  const { calls } = run('/profile', `?address=${MIXED}`);
  assert.deepEqual(calls.map((c) => c.url), [
    '/api/public/config',
    `/api/public/profile?address=${MIXED}`,
    `/api/public/artworks?creator=${MIXED}&limit=24`
  ]);
  assert.equal(calls[0].init.credentials, 'include');
});

test('your own profile carries no address, so the cached wallet is used', () => {
  const { calls } = run('/profile', '', { artsoul_wallet: MIXED.toLowerCase() });
  assert.deepEqual(calls.slice(1).map((call) => call.url), [
    `/api/public/profile?address=${MIXED.toLowerCase()}`,
    `/api/public/artworks?creator=${MIXED.toLowerCase()}&limit=24`
  ]);
});

test('no wallet anywhere means no gallery guess', () => {
  const { calls } = run('/profile', '');
  assert.deepEqual(calls.map((c) => c.url), ['/api/public/config']);
});

test('a request is handed to exactly one consumer, never cached', () => {
  const { api } = run('/profile', `?address=${MIXED}`);
  const path = `/api/public/artworks?creator=${MIXED}&limit=24`;
  assert.ok(api.take(path), 'the first consumer receives it');
  assert.equal(api.take(path), null, 'a second consumer must issue its own request');
});

test('an address is matched whatever case it was written in', () => {
  // The URL carries the checksummed form and the database row is lower case.
  const { api } = run('/profile', `?address=${MIXED}`);
  assert.ok(api.take(`/api/public/artworks?creator=${MIXED.toLowerCase()}&limit=24`));
});

test('a path nobody prefetched returns nothing', () => {
  const { api } = run('/', '');
  assert.equal(api.take('/api/public/auction-live?auction_id=7'), null);
});

test('the homepage asks for the feed it actually renders', () => {
  const { calls } = run('/', '');
  assert.deepEqual(calls.map((c) => c.url), ['/api/public/config', '/api/public/artworks?limit=100']);
});

test('the gallery starts its exact public feed once before page modules are ready', () => {
  const gallery = fs.readFileSync('src/entries/gallery.jsx', 'utf8');
  const limit = Number(gallery.match(/getPublicProjectionArtworks\(archive \? \{ view: 'archive', limit: \d+ \} : \{ limit: (\d+)/)?.[1]);
  assert.ok(Number.isFinite(limit), 'the opening gallery query has an explicit limit');
  const request = `/api/public/artworks?limit=${limit}`;
  for (const path of ['/gallery', '/gallery/', '/gallery.html']) {
    const { calls, api } = run(path, '?performanceProbe=fresh');
    assert.deepEqual(calls.map(call => call.url), ['/api/public/config', request]);
    assert.deepEqual(calls[1].init, { method: 'GET', credentials: 'include' });
    assert.ok(api.take(request));
    assert.equal(api.take(request), null, 'a later refresh must issue a new request');
    assert.deepEqual(run(path, '?archive=1').calls.map(call => call.url), ['/api/public/config']);
  }
});

test('a failed gallery head start reaches the normal error path and the next read can recover', async () => {
  const request = '/api/public/artworks?limit=200';
  const win = { location: { pathname: '/gallery', search: '' }, localStorage: { getItem: () => null } };
  let galleryCalls = 0;
  const fetch = async url => {
    if (url !== request) return { ok: true, text: async () => '{}' };
    galleryCalls++;
    if (galleryCalls === 1) throw new Error('Temporary network failure');
    return { ok: true, text: async () => JSON.stringify({ data: [{ id: 'fresh' }] }) };
  };
  new Function('window', 'fetch', 'URLSearchParams', 'localStorage', 'Map', script)(
    win, fetch, URLSearchParams, win.localStorage, Map
  );
  assert.equal(galleryCalls, 1, 'the head starts the request');
  const readSource = client.slice(client.indexOf('async function backendRead('), client.indexOf('// Receipt-backed UI bridge'));
  const read = new Function('window', 'fetch', readSource + '; return backendRead;')(win, fetch);
  await assert.rejects(read(request), /Temporary network failure/);
  assert.equal(galleryCalls, 1, 'a consumed failure is not duplicated');
  assert.deepEqual(await read(request), { data: [{ id: 'fresh' }] });
  assert.equal(galleryCalls, 2, 'the next read uses the normal fresh request');
});

test('a clean artwork route starts the exact projection request from the head', () => {
  const { calls } = run('/artwork/v41%3A84532%3A31', '');
  assert.deepEqual(calls.map((call) => call.url), [
    '/api/public/config',
    '/api/public/artworks?id=v41%3A84532%3A31&limit=1'
  ]);
});

test('issuer-qualified artwork URLs never prefetch a prototype artwork by the same number', () => {
  for (const search of ['?core_address=0x1', '?nft_address=0x2', '?core_address=0x1&nft_address=0x2']) {
    assert.deepEqual(run('/artwork/7', search).calls.map(call => call.url), ['/api/public/config']);
  }
});

test('a short artwork URL hands its response to the composite-id consumer', () => {
  for (const [path, query] of [['/artwork/7', ''], ['/artwork.html', '?id=7']]) {
    const { calls, api } = run(path, query);
    const request = '/api/public/artworks?id=v41%3A84532%3A7&limit=1';
    assert.equal(calls[1].url, request);
    assert.ok(api.take(request));
    assert.equal(api.take(request), null);
  }
});

test('public configuration consumes the early request once across concurrent callers', async () => {
  const body = client.slice(client.indexOf('async function loadSupabasePublicConfig()'), client.indexOf('// Export for OAuth'));
  let takes = 0;
  let fetches = 0;
  const window = { ArtSoulPrefetch: { take(path) {
    assert.equal(path, '/api/public/config');
    takes++;
    return Promise.resolve({ ok: true, text: async () => JSON.stringify({ supabaseUrl: 'https://example.test', supabaseAnonKey: 'public' }) });
  } } };
  const load = new Function('window', 'supabaseSingleton', 'fetch', body + '; return loadSupabasePublicConfig;')(
    window, {}, () => { fetches++; throw new Error('duplicate config request'); }
  );
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(a, b);
  assert.equal(takes, 1);
  assert.equal(fetches, 0);
});

for (const failure of ['network', 'http', 'json', 'incomplete']) {
  test(`public configuration recovers from a ${failure} failure and shares the retry`, async () => {
    const body = client.slice(client.indexOf('async function loadSupabasePublicConfig()'), client.indexOf('// Export for OAuth'));
    let takes = 0, fetches = 0;
    const failed = failure === 'network' ? Promise.reject(new Error('Offline')) : Promise.resolve({
      ok: failure !== 'http', text: async () => failure === 'json' ? '{' : JSON.stringify({message: 'Unavailable'})
    });
    const window = {ArtSoulPrefetch: {take() { takes++; return takes === 1 ? failed : null; }}};
    const singleton = {};
    const load = new Function('window', 'supabaseSingleton', 'fetch', body + '; return loadSupabasePublicConfig;')(
      window, singleton, async () => {fetches++; return {ok: true, text: async () => JSON.stringify({supabaseUrl: 'https://example.test', supabaseAnonKey: 'public'})};}
    );
    assert.deepEqual((await Promise.allSettled([load(), load()])).map(result => result.status), ['rejected', 'rejected']);
    assert.equal(fetches, 0, 'the failed head start is consumed once');
    const [a, b] = await Promise.all([load(), load()]);
    assert.equal(a, b); assert.equal(fetches, 1); assert.equal(takes, 2);
    assert.equal(await load(), a); assert.equal(fetches, 1, 'success remains cached');
  });
}

test('a retired configuration failure cannot clear its replacement request', async () => {
  const body = client.slice(client.indexOf('async function loadSupabasePublicConfig()'), client.indexOf('// Export for OAuth'));
  let reject;
  const singleton = {};
  const load = new Function('window', 'supabaseSingleton', 'fetch', body + '; return loadSupabasePublicConfig;')(
    {}, singleton, () => new Promise((resolve, fail) => {reject = fail;})
  );
  const old = load();
  const replacement = Promise.resolve({supabaseUrl: 'https://example.test', supabaseAnonKey: 'public'});
  singleton.configPromise = replacement;
  reject(new Error('Old request failed'));
  await assert.rejects(old);
  assert.equal(singleton.configPromise, replacement);
});

test('the legacy artwork query starts the same exact projection request', () => {
  const { calls } = run('/artwork.html', '?id=v41%3A84532%3A31');
  assert.deepEqual(calls.map((call) => call.url), [
    '/api/public/config',
    '/api/public/artworks?id=v41%3A84532%3A31&limit=1'
  ]);
});

test('backendRead consumes the head start when there is one', () => {
  assert.match(client, /const started = window\.ArtSoulPrefetch\?\.take\?\.\(path\);/);
  assert.match(client, /const response = started \? await started : await fetch\(path, \{/);
});

test('the request string matches what the page will ask for', () => {
  // The key is the request string, so parameter order matters. profile.jsx
  // builds { creator, limit } and index.js builds { limit }.
  const profile = fs.readFileSync('src/entries/profile.jsx', 'utf8');
  assert.match(profile, /\{ creator: walletAddress, limit,/);

  // A-79 bounded the opening read, and the two sides have to agree on the size
  // or the head start is never taken: the page issues a second request and the
  // prefetch has spent bandwidth during first paint for nothing. Read the number
  // from profile.jsx rather than repeating it, so changing it in one place fails
  // here instead of silently costing the head start.
  const firstPage = Number((profile.match(/const FIRST_GALLERY_PAGE = (\d+)/) || [])[1]);
  assert.ok(Number.isFinite(firstPage), 'profile.jsx must name its first page size');
  assert.ok(
    script.includes("'/api/public/artworks?creator=' + wallet + '&limit=" + firstPage + "'"),
    `the prefetch must request limit=${firstPage} to match the page's opening read`
  );
  assert.match(client, /`\/api\/public\/profile\?address=\$\{encodeURIComponent\(normalizedAddress\)\}`/);
  const index = fs.readFileSync('src/entries/index.js', 'utf8');
  assert.match(index, /getPublicProjectionArtworks\(\{ limit: 100 \}, true\)/);
});

test('every shared-header page loads it, and the build ships it', () => {
  for (const page of SHARED_HEADER_PAGES) {
    const html = fs.readFileSync(page, 'utf8');
    // Async, never blocking: only the prepaint bridge may hold up parsing, and
    // this is not a first-paint concern. It still executes within a few hundred
    // milliseconds, long before the modules that would otherwise issue this
    // request at 3.3 seconds.
    assert.match(html, /<script src="\/data-prefetch\.js\?v=\d+" async><\/script>/, `${page} must load the prefetch asynchronously`);
    const prefetch = html.indexOf('data-prefetch.js');
    if (page === 'index.html' || page === 'gallery.html' || page === 'artwork.html') {
      assert.equal(html.lastIndexOf('data-prefetch.js'), prefetch, `${page}: one projection handoff`);
      const charset = html.indexOf('<meta charset=');
      const viewport = html.indexOf('<meta name="viewport"');
      assert.ok(charset >= 0 && charset < prefetch && prefetch < viewport,
        `${page}: discover the async request before the build inserts critical CSS after the viewport metadata`);
    } else {
      assert.ok(prefetch > html.indexOf('header-prepaint.js'), `${page}: prepaint remains first`);
    }
  }
  assert.match(fs.readFileSync('vite.config.js', 'utf8'), /'data-prefetch\.js',/);
});

test('a tab already seen this visit is shown without another round trip', () => {
  // Switching tabs went to the network every time, so the previous tab's cards
  // stayed on screen for the round trip and read as a flash of the wrong
  // content. Each tab's result is kept for this visit only.
  const profile = fs.readFileSync('src/entries/profile.jsx', 'utf8');
  assert.match(profile, /const galleryCacheRef = useRef\(new Map\(\)\);/);
  assert.match(profile, /const cached = galleryCacheRef\.current\.get\(cacheKey\);/);
  // Keyed by wallet too, so one profile can never read another's list.
  assert.match(profile, /const cacheKey = `\$\{String\(activeProfile\?\.wallet_address \|\| ''\)\.toLowerCase\(\)\}:\$\{requestedGallery\}`/);
  // A transaction just changed the chain: those callers ask for a fresh read.
  assert.match(profile, /addEventListener\('artsoul:auction-confirmed', refresh\)/);
  assert.match(profile, /const refresh = \(\) => \{ if \(profile\?\.wallet_address\) void loadMyArtworks\(null, \{fresh: true\}\)/);
  assert.match(profile, /if \(fresh\) galleryCacheRef\.current\.clear\(\);/);
  // It never becomes a source of truth: the network result always replaces it.
  assert.match(profile, /galleryCacheRef\.current\.set\(cacheKey, result\.items\);/);
});

test('a placeholder does not announce itself', () => {
  // The skeleton carried the Future glow and a sweeping highlight, so a page
  // that waited a second read as a fault rather than as loading.
  const css = fs.readFileSync('unified-styles.css', 'utf8');
  assert.doesNotMatch(css, /artsoulSkeletonSweep/);
  assert.doesNotMatch(css, /body\.future \.artsoul-skeleton/);
});
