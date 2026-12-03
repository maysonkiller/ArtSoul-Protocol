const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const unavailable = () => Object.assign(new Error('Source unavailable'), { code: 'ARTWORK_READ_UNAVAILABLE' });
const row = id => ({ id, title: 'Test artwork', source: 'v41_projection', file_url: '/test.png' });
const tick = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor() { this.children = []; this.dataset = {}; this.hidden = true; this.attributes = {}; }
  appendChild(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  set innerHTML(value) { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = value; }
}

async function homeHarness(read) {
  const { discloseHomePromotion } = await import('../src/ui/components/home-banner-card.js');
  const source = fs.readFileSync('src/entries/index.js', 'utf8');
  const ids = Object.fromEntries(['artworkGallery', 'homepageFeedError', 'homepageFeedRetry',
    'homepageFeedErrorMessage', 'homepageMetrics', 'homepageMetricsStatus', 'homepageFeaturedSection',
    'homepageFeaturedRow', 'homepageFeaturedSummary'].map(id => [id, new Element()]));
  const metrics = Object.fromEntries(['artists_onboarded', 'auctions_completed', 'unique_collectors',
    'settled_volume_eth'].map(key => [key, new Element()]));
  ids.homepageMetrics.querySelector = selector => metrics[selector.match(/"([^"]+)"/)[1]];
  ids.homepageMetrics.querySelectorAll = () => Object.values(metrics);
  const window = { ArtSoulDB: { getPublicProjectionArtworks: async (options, strict) => {
    assert.equal(strict, true); return read(options);
  } }, ArtSoulArtworkCard: { hasSafeMedia: () => true, createCardElement: art => Object.assign(new Element(), { artwork: art }) } };
  // Slice harness intentionally strips imports; the real showcase has its own
  // focused tests and must not override public-feed error semantics here.
  const context = vm.createContext({ window, discloseHomePromotion, renderHomeShowcase: () => {}, document: { getElementById: id => ids[id], createElement: () => new Element() },
    localStorage: { getItem: () => '[]' }, console: { error() {} } });
  vm.runInContext(source.slice(source.indexOf('        function normalizeProtocolArtworkId'),
    source.indexOf('        // The entry is mounted')), context);
  return { ids, metrics, load: () => vm.runInContext('loadHomeArtworks()', context) };
}

test('homepage cold failure is unavailable, not empty; retry recovers cards and metrics', async () => {
  let fail = true;
  const data = [row('v41:84532:38')];
  data.public_metrics = { artists_onboarded: 5, auctions_completed: 45, unique_collectors: 5, settled_volume_eth: '0.0265' };
  const h = await homeHarness(() => { if (fail) throw unavailable(); return data; });
  await h.load();
  assert.equal(h.ids.homepageFeedError.hidden, false);
  assert.match(h.ids.homepageFeedErrorMessage.textContent, /temporarily unavailable/);
  assert.equal(h.ids.artworkGallery.children.length, 0);
  assert.equal(h.ids.artworkGallery.attributes['aria-busy'], 'false');
  assert.equal(h.ids.homepageFeedRetry.disabled, false);
  assert.equal(h.ids.homepageMetricsStatus.hidden, false);
  fail = false;
  await h.load();
  assert.equal(h.ids.homepageFeedError.hidden, true);
  assert.equal(h.ids.artworkGallery.children[0].artwork.id, data[0].id);
  assert.equal(h.ids.homepageMetricsStatus.hidden, true);
  assert.equal(h.metrics.auctions_completed.textContent, '45');
  fail = true;
  await h.load();
  assert.equal(h.ids.artworkGallery.children[0].artwork.id, data[0].id);
  assert.match(h.ids.homepageFeedErrorMessage.textContent, /last loaded/);
  assert.equal(h.metrics.auctions_completed.textContent, '—');
});

test('homepage successful empty response remains distinct and can later populate', async () => {
  let data = [];
  const h = await homeHarness(() => data);
  await h.load();
  assert.equal(h.ids.homepageFeedError.hidden, true);
  assert.equal(h.ids.artworkGallery.children[0].textContent, 'Awaiting live testnet artworks');
  data = [row('v41:84532:38')];
  await h.load();
  assert.equal(h.ids.artworkGallery.className, 'gallery');
  assert.equal(h.ids.artworkGallery.children[0].artwork.id, data[0].id);
});

test('homepage ignores an older failed request after a newer successful response', async () => {
  let reject;
  const pending = new Promise((_, fail) => { reject = fail; });
  let reads = 0;
  const h = await homeHarness(() => ++reads === 1 ? pending : [row('v41:84532:38')]);
  const older = h.load();
  await h.load();
  reject(unavailable());
  await older;
  assert.equal(h.ids.homepageFeedError.hidden, true);
  assert.equal(h.ids.artworkGallery.children.length, 1);
});

const descendants = node => !node || typeof node !== 'object' ? [] :
  [node, ...[node.props?.children].flat(Infinity).flatMap(descendants)];
const text = node => typeof node === 'string' ? node : typeof node === 'number' ? String(node) :
  node && typeof node === 'object' ? [node.props?.children].flat(Infinity).map(text).join('') : '';

async function galleryHarness(read, hash = '#discover') {
  const source = fs.readFileSync('src/entries/gallery.jsx', 'utf8');
  const { transformWithOxc } = await import('vite');
  const { code } = await transformWithOxc(source.slice(0, source.lastIndexOf('        createRoot('))
    .replace(/^import .*;\r?\n/gm, ''), 'gallery-outage.jsx', { jsx: { runtime: 'classic' } });
  const states = [], refs = [], listeners = {}, effects = [];
  let stateIndex, refIndex, mounted = false;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; },
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useEffect(fn) { if (!mounted) effects.push(fn); }
  };
  const window = { location: { hash }, addEventListener: (key, fn) => { listeners[key] = fn; },
    ArtSoulDB: { getPublicProjectionArtworks: async (options, strict) => { assert.equal(strict, true); return read(options); } },
    ArtSoulArtworkCard: { hasSafeMedia: () => true, ReactCard: () => null, detailHref: art => '/artwork/' + art.id },
    ArtSoulDiscovery: { filterForGalleryTab: rows => rows } };
  const { ordinaryRelease, earlierRecord, reviewedPair } = await import('../src/ui/pilot-catalog.js');
  const render = vm.runInNewContext(code + '\nGalleryPage;', { React, window, ordinaryRelease, earlierRecord, reviewedPair, document: { addEventListener() {} },
    useAuctionExpiry: () => 0, CardGridSkeleton: function CardGridSkeleton() {}, setTimeout: () => 1, clearTimeout() {}, console: { error() {} } });
  let tree;
  const update = () => { stateIndex = refIndex = 0; tree = render(); if (!mounted) { mounted = true; effects.forEach(fn => fn()); } };
  update();
  return { update, listeners, nodes: () => descendants(tree), text: () => text(tree),
    retry: () => descendants(tree).find(node => node.type === 'button' && text(node) === 'Retry')?.props.onClick() };
}

test('gallery failure never claims zero artworks; retry recovers, failed refresh keeps cards', async () => {
  let fail = true;
  const h = await galleryHarness(() => { if (fail) throw unavailable(); return [row('v41:84532:38')]; });
  await tick(); h.update();
  assert.match(h.text(), /Artworks are temporarily unavailable/);
  assert.doesNotMatch(h.text(), /Showing 0|Awaiting live|Publish Artwork/);
  fail = false;
  await h.retry(); h.update();
  assert.match(h.text(), /Showing 1 artwork in/);
  assert.doesNotMatch(h.text(), /temporarily unavailable/);
  fail = true;
  h.listeners['artsoul:resale-confirmed']();
  await tick(); h.update();
  assert.match(h.text(), /last loaded results/);
  assert.equal(h.nodes().filter(node => node.props?.artwork?.id === 'v41:84532:38').length, 1);
});

test('gallery genuine empty success retains its usual empty-state messaging', async () => {
  const h = await galleryHarness(() => []);
  await tick(); h.update();
  assert.match(h.text(), /Showing 0 artworks/);
  assert.doesNotMatch(h.text(), /temporarily unavailable/);
});

test('a registration catalog without market coverage does not claim that there are zero listings', async () => {
  const data = Object.assign([], { active_catalog: { market_activity_available: false } });
  for (const hash of ['#marketplace', '#live_auctions']) {
    const h = await galleryHarness(() => data, hash);
    await tick(); h.update();
    assert.match(h.text(), /Live bidding and listing updates are currently unavailable/);
    assert.doesNotMatch(h.text(), /Showing 0|No resale listings|Awaiting live/);
  }
});

test('Collections links to drafting and verification regardless of artwork feed state or legacy labels', async () => {
  for (const read of [() => { throw unavailable(); }, () => [{ ...row('legacy-artwork'), is_collection: true }]]) {
    const h = await galleryHarness(read, '#collections');
    for (const phase of ['loading', 'settled']) {
      if (phase === 'settled') { await tick(); h.update(); }
      assert.match(h.text(), /Collections are not live yet/);
      assert.ok(h.nodes().some(node => node.props.href === '/collection-builder'));
      assert.ok(h.nodes().some(node => node.props.href === '/docs-protocol#collection-verification'));
      assert.doesNotMatch(h.text(), /Loading artworks|temporarily unavailable|Showing [01] artwork/);
      assert.ok(!h.nodes().some(node => node.props?.artwork || node.type?.name === 'CardGridSkeleton'));
    }
  }
});

test('a gallery refresh keeps the current results visible, including an empty selection', async () => {
  for (const rows of [[], [row('v41:84532:38')]]) {
    let completeRefresh;
    const pending = new Promise(resolve => { completeRefresh = resolve; });
    let reads = 0;
    const h = await galleryHarness(() => ++reads === 1 ? rows : pending);
    await tick(); h.update();
    const settledText = h.text();
    h.listeners['artsoul:resale-confirmed']();
    await tick(); h.update();
    assert.equal(h.text(), settledText);
    assert.ok(!h.nodes().some(node => node.type?.name === 'CardGridSkeleton'));
    completeRefresh([row('v41:84532:39')]);
    await tick(); h.update();
    assert.ok(h.nodes().some(node => node.props?.artwork?.id === 'v41:84532:39'));
  }
});

test('gallery ignores an older failed request after a newer successful response', async () => {
  let reject;
  const pending = new Promise((_, fail) => { reject = fail; });
  let reads = 0;
  const h = await galleryHarness(() => ++reads === 1 ? pending : [row('v41:84532:38')]);
  h.listeners['artsoul:resale-confirmed']();
  await tick(); h.update();
  reject(unavailable());
  await tick(); h.update();
  assert.match(h.text(), /Showing 1 artwork in/);
  assert.doesNotMatch(h.text(), /temporarily unavailable/);
});

test('gallery counts available previews and retries failed media without reloading artwork data', async () => {
  const rows = [row('first'), row('second')];
  let reads = 0;
  const h = await galleryHarness(() => { reads++; return rows; });
  await tick(); h.update();
  const cards = () => h.nodes().filter(node => node.props?.onMediaUnavailable);
  const markFailed = node => { node.props.onMediaUnavailable(node.props.artwork); h.update(); };
  markFailed(cards()[0]);
  assert.match(h.text(), /Showing 1 artwork in/);
  assert.equal(cards().length, 1);
  markFailed(cards()[0]);
  assert.match(h.text(), /2 artwork previews could not load/);
  assert.match(h.text(), /Showing 0 artworks/);
  assert.doesNotMatch(h.text(), /Awaiting live testnet artworks|Publish Artwork/);
  rows[0].file_url = '/replacement.png';
  h.listeners['artsoul:resale-confirmed']();
  await tick(); h.update();
  assert.equal(cards().length, 1, 'a replacement URL is attempted immediately');
  h.nodes().find(node => node.type === 'button' && text(node) === 'Retry previews').props.onClick();
  h.update();
  assert.equal(cards().length, 2);
  assert.doesNotMatch(h.text(), /could not load/);
  assert.equal(reads, 2, 'preview retry does not fetch the projection again');
});
