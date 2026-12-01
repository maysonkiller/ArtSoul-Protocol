// Smoke test for the cached /api/public/artworks projection restored with the
// egress fix (PR #66). Insurance for the three list/detail behaviors that keep
// egress low without breaking the UI:
//   * list responses are non-empty and cannot CDN-cache moderated identities;
//   * a direct id/artwork lookup is private+no-store and carries fresh bids;
//   * the moderation table is read with a narrow column select, never select=*.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const FUTURE_ISO = '2099-01-01T00:00:00.000Z';

function tableOf(path) {
  return String(path).split('?')[0];
}

function loadHandler({ missDirectArtworkOnce = false, beforeRead = async () => {}, readMetadata = async () => ({ name: 'Smoke Art', image: 'https://img.test/a.png' }) } = {}) {
  const calls = [];
  let directArtworkReads = 0;
  const supabaseRest = async (path) => {
    calls.push(path);
    await beforeRead(tableOf(path));
    switch (tableOf(path)) {
      case 'v41_artworks':
        if (missDirectArtworkOnce && directArtworkReads++ === 0) {
          return [];
        }
        return [{
          chain_id: 84532, artwork_id: '7', creator: '0xCreator',
          metadata_uri: 'https://example.test/meta.json', minted: false, token_id: '',
          canonical_floor: '0', active_auction_id: '42', block_number: 100,
          transaction_hash: '0xhash', indexed_at: FUTURE_ISO, last_updated_at: FUTURE_ISO
        }];
      case 'v41_auctions':
        return [{
          chain_id: 84532, auction_id: '42', artwork_id: '7', status: 'active',
          start_price: '1000000000000000000', end_time: FUTURE_ISO,
          current_bid: '1500000000000000000', current_bidder: '0xBidder', winner: null,
          winning_bid: '0', settlement_deadline: null, final_price: '0', token_id: ''
        }];
      case 'v41_bids':
        return [{
          chain_id: 84532, auction_id: '42', artwork_id: '7', bidder: '0xBidder',
          bid_amount: '1500000000000000000', block_number: 120, log_index: 2,
          transaction_hash: '0xbidtx', indexed_at: FUTURE_ISO
        }];
      case 'artwork_moderation_visibility':
        return [{ chain_id: 84532, artwork_id: '7', hidden: false }];
      case 'v41_public_metrics':
        return [{
          chain_id: 84532,
          artists_onboarded: '12',
          auctions_completed: '8',
          unique_collectors: '5',
          settled_volume_wei: '3250000000000000000',
          last_updated_block: '456',
          updated_at: FUTURE_ISO
        }];
      default:
        return [];
    }
  };

  const source = fs
    .readFileSync('src/api/routes/public/artworks.js', 'utf8')
    .replace(/^import[^\n]*\n/gm, '') // drop backend.js + moderation-access imports; inject mocks
    .replace('export default async function handler', 'this.handler = async function handler')
    .replace(/^export (?!default)/gm, '');

  const context = vm.createContext({
    allowMethods: () => true,
    PUBLIC_PROFILE_SOURCE: 'public_profile_content',
    readNftOwnershipConfig: () => null,
    readNftOwnershipBoundary: async () => null,
    readNftOwnership: async () => null,
    readArtworkAuraKinds: async () => new Map(),
    recheckNftOwnership: async () => null,
    readWithNftOwnershipRetry: operation => operation(),
    sendError: (res, error) => res.status(error.statusCode || 500).json({ error: error.code, message: error.message }),
    supabaseRest,
    validateArtworkId: (value) => { const s = String(value ?? '').trim(); return s || null; },
    getModerationAccess: async () => ({ canModerate: false }),
    readArtworkMetadata: readMetadata,
    fetch: async () => ({ ok: true, json: async () => ({ name: 'Smoke Art', image: 'https://img.test/a.png' }) }),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    console: { warn() {}, error() {}, log() {} },
    process: { env: {} }
  });
  vm.runInContext(fs.readFileSync('src/features/artwork/ai-valuation-values.js', 'utf8').replace(/^export /gm, '') + '\n' + source, context);
  return { handler: context.handler, calls };
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

test('full-feed identities start early and selected metadata waits for lifecycle selection', async () => {
  let release, metadataReads = 0;
  const slow = new Promise(resolve => {release = resolve;});
  const {handler, calls} = loadHandler({beforeRead: table => table === 'v41_bids' ? slow : undefined,
    readMetadata: async () => {metadataReads++; return {name:'Parallel metadata', image:'https://img.test/a.png'};}});
  const res = fakeRes(), work = handler({query:{}},res);
  await new Promise(resolve => setImmediate(resolve));
  const earlyMetadata = metadataReads, earlyIdentity = calls.some(path => tableOf(path) === 'public_profile_content');
  assert.equal(res.body, null, 'unresolved lifecycle data is not skipped');
  release(); await work;
  assert.equal(earlyMetadata, 0, 'no unselected metadata is fetched before lifecycle selection');
  assert.equal(metadataReads, 1, 'the selected card is hydrated after selection');
  assert.equal(earlyIdentity, true);
  assert.equal(res.body.data[0].title, 'Parallel metadata');
  assert.equal(res.body.public_metrics.auctions_completed, 8);
});

test('cold-cache list response is non-empty without caching mutable public identities', async () => {
  const { handler, calls } = loadHandler();
  const res = fakeRes();
  await handler({ query: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.ok(res.body.count >= 1, 'list returns at least one card on a cold cache');
  assert.equal(res.body.data[0].id, 'v41:84532:7');
  assert.equal(res.headers['cache-control'], 'private, no-store');

  const modCall = calls.find(p => tableOf(p) === 'artwork_moderation_visibility');
  assert.ok(modCall, 'moderation visibility table is queried');
  assert.ok(modCall.includes('select=chain_id,artwork_id::text,hidden'), 'narrow moderation select with exact protocol identity');
  assert.ok(!calls.some(p => p.includes('select=*')), 'no select=* anywhere in the projection build');
  assert.equal(res.body.public_metrics.chain_id, 84532);
  assert.equal(res.body.public_metrics.artists_onboarded, 12);
  assert.equal(res.body.public_metrics.auctions_completed, 8);
  assert.equal(res.body.public_metrics.unique_collectors, 5);
  assert.equal(res.body.public_metrics.settled_volume_eth, '3.25');
  assert.equal(res.body.public_metrics.as_of_block, 456);
  assert.equal(res.body.public_metrics.updated_at, FUTURE_ISO);
  const metricsCalls = calls.filter(p => tableOf(p) === 'v41_public_metrics');
  assert.equal(metricsCalls.length, 1, 'one precomputed aggregate row is read per cached snapshot');
  assert.match(metricsCalls[0], /chain_id=eq\.84532&limit=1/);
  assert.doesNotMatch(metricsCalls[0], /select=\*/);
});

test('direct artwork lookup is private+no-store and carries fresh bids', async () => {
  const { handler, calls } = loadHandler();
  const res = fakeRes();
  await handler({ query: { chain_id: '84532', artwork_id: '7' } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  const card = res.body.data[0];
  assert.equal(card.artwork_id, '7');
  assert.ok(Array.isArray(card.bids) && card.bids.length === 1, 'direct lookup attaches bids');
  assert.equal(card.bids[0].bidder, '0xBidder');
  assert.equal(card.bids[0].bid_amount, '1.5'); // wei -> eth
  assert.equal(res.body.public_metrics, null, 'private direct lookup does not fetch or expose homepage metrics');
  assert.equal(res.headers['cache-control'], 'private, no-store');
});

test('a negative direct lookup is not retained for the projection TTL', async () => {
  const { handler, calls } = loadHandler({ missDirectArtworkOnce: true });
  const first = fakeRes();
  const second = fakeRes();

  await handler({ query: { chain_id: '84532', artwork_id: '7' } }, first);
  await handler({ query: { chain_id: '84532', artwork_id: '7' } }, second);

  assert.equal(first.body.count, 0, 'the first read can precede indexer projection');
  assert.equal(second.body.count, 1, 'the next read can observe the newly indexed artwork');
  assert.equal(
    calls.filter(path => tableOf(path) === 'v41_artworks').length,
    2,
    'the empty direct lookup is fetched again instead of staying cached'
  );
});

test('a source outage returns an uncached unavailable response for feeds and artwork details', async () => {
  for (const query of [{}, { id: '7' }]) {
    const { handler } = loadHandler({ beforeRead: async table => {
      if (table === 'v41_artworks') throw Object.assign(new Error('Private provider failure detail'), {
        code: 'SUPABASE_QUERY_FAILED', statusCode: 500
      });
    } });
    const res = fakeRes();
    await handler({ query }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.body.error, 'ARTWORKS_UNAVAILABLE');
    assert.equal(res.body.success, undefined);
    assert.equal(res.body.data, undefined);
    assert.doesNotMatch(JSON.stringify(res.body), /Private provider/);
  }
});

test('a successful empty source is still an ordinary empty catalogue', async () => {
  const { handler } = loadHandler({ missDirectArtworkOnce: true });
  const res = fakeRes();
  await handler({ query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.count, 0);
});

test('unavailable optional metrics do not suppress valid artworks', async () => {
  const { handler } = loadHandler({ beforeRead: async table => {
    if (table === 'v41_public_metrics') throw new Error('Metrics unavailable');
  } });
  const res = fakeRes();
  await handler({ query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.public_metrics, null);
});

test('a recovered direct source is visible on the next request after an outage', async () => {
  let unavailable = true;
  const { handler } = loadHandler({ beforeRead: async table => {
    if (unavailable && table === 'v41_artworks') throw new Error('Provider unavailable');
  } });
  const first = fakeRes();
  await handler({ query: { id: '7' } }, first);
  assert.equal(first.statusCode, 503);
  unavailable = false;
  const second = fakeRes();
  await handler({ query: { id: '7' } }, second);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.count, 1);
});
