import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import artworks, { readActiveOrdinaryCatalog, readVisibleArtworkCards } from '../src/api/routes/public/artworks.js';
import provenance from '../src/api/routes/public/artwork-provenance.js';
import saved from '../src/api/routes/saved.js';
import { setWalletSession } from '../src/api/backend.js';

const record = JSON.parse(await readFile(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url)));
const scope = { chain_id: record.chainId, core_address: record.coreAddress, nft_address: record.nftAddress };
const registration = record.registration;
const buyer = record.mintBlockEvidence.firstCollector;
const empty = Object.fromEntries(('auction_id token_id price_wei first_collector sale_hash sale_block sale_log mint_log mint_time ' +
  'open_hash open_block open_log open_time start_wei duration_seconds close_log payment_deadline').split(' ').map(key => [key, null]));
const work = (id, creator = registration.creator) => ({
  ...scope, ...empty, artwork_id: String(id), creator, block_number: registration.blockNumber + id - 1,
  log_index: registration.logIndex, transaction_hash: registration.transactionHash,
  metadata_uri_hex: Buffer.from('urn:artsoul:work:' + id).toString('hex'), catalog_title: 'Artwork ' + id
});
const signed = { ...work(1), token_id: record.mintBlockEvidence.tokenId, auction_id: record.auctionId,
  price_wei: '1000000000000000', first_collector: buyer, sale_hash: record.transactionHash, sale_block: record.blockNumber,
  sale_log: record.settlementLogIndex, mint_log: record.mintBlockEvidence.transferLogIndex, mint_time: '2026-11-26T22:00:00Z' };

function setup(t, respond, settings = {}) {
  const env = { ARTSOUL_ACTIVE_ORDINARY_CATALOG: 'true', ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true',
    ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: record.coreAddress, ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA: record.nftAddress,
    SUPABASE_URL: 'https://catalog.test', SUPABASE_SERVICE_ROLE_KEY: 'test', ...settings };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(previous)) v === undefined ? delete process.env[k] : process.env[k] = v; });
  return t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://catalog.test');
    if (url.pathname === '/rest/v1/ordinary_catalog_receipts') {
      for (const [key, value] of Object.entries(scope)) assert.equal(url.searchParams.get(key), 'eq.' + value);
      if (options.headers.Prefer) assert.equal(options.headers.Prefer, 'count=exact');
    }
    return respond(url);
  });
}
const rows = (items, count = items.length) => Response.json(items, { headers: {
  'Content-Range': items.length ? `0-${items.length - 1}/${count}` : `*/${count}`
} });
async function get(query = {}, handler = artworks, headers = {}) {
  const res = { headers: {}, setHeader(k,v) { this.headers[k] = v; }, status(code) { this.code = code; return this; },
    json(body) { this.body = body; } };
  await handler({ method: 'GET', query, headers }, res);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  return res;
}

test('active feed, qualified detail and creator pages use visible registrations from one pair', async t => {
  const call = setup(t, url => {
    assert.equal(url.pathname, '/rest/v1/ordinary_catalog_receipts');
    const params = url.searchParams;
    assert.equal(params.get('order'), 'artwork_id.desc');
    const items = [work(3), work(2, buyer), signed].filter(row =>
      (!params.has('creator') || params.get('creator') === 'eq.' + row.creator) &&
      (!params.has('artwork_id') || (params.get('artwork_id').startsWith('eq.') ? params.get('artwork_id') === 'eq.' + row.artwork_id :
        BigInt(row.artwork_id) < BigInt(params.get('artwork_id').slice(3)))));
    return rows(items.slice(0, 2), items.length);
  });
  const first = await get({ limit: '200' });
  assert.equal(first.code, 200);
  assert.deepEqual(first.body.active_catalog, { ...scope, market_activity_available: false });
  assert.equal(first.body.receipt_catalog, undefined);
  assert.equal(first.body.public_metrics, null);
  assert.equal(first.body.next_before_artwork_id, '2');
  assert.deepEqual(first.body.data.map(row => row.artwork_id), ['3', '2']);
  const next = await get({ before_artwork_id: first.body.next_before_artwork_id });
  const [sale] = next.body.data;
  assert.equal(next.body.next_before_artwork_id, null);
  assert.equal(sale.mint_transaction_hash, record.transactionHash);
  assert.equal(sale.primary_sale_eth, '0.001');
  assert.equal(first.body.data[0].primary_sale_eth, null);
  assert.equal(sale.current_owner_address, null);
  assert.equal(sale.auction_winner_address, buyer);
  assert.deepEqual((await get({ ...scope, artwork_id: '1' })).body.data, [sale]);
  const creator = await get({ creator: registration.creator, limit: 1 });
  assert.equal(creator.body.creator_page.has_more, true);
  const second = await get({ creator: registration.creator, creator_cursor: creator.body.creator_page.next_cursor });
  assert.deepEqual(second.body.data, [sale]);
  assert.equal(second.body.creator_page.has_more, false);
  const numberOfReads = call.mock.callCount();
  for (const query of [{ creator: 'wrong' }, { before_artwork_id: '00' }, { ...scope, nft_address: buyer, artwork_id: '1' },
    { ...scope, artwork_id: '1', view: 'archive' }, { creator: registration.creator, creator_cursor: '1:11155111:1' }]) {
    assert.ok([400, 404].includes((await get(query)).code));
  }
  for (const query of [{ owner: buyer }, { view: 'marketplace' }, { view: 'auctions' }]) assert.equal((await get(query)).code, 503);
  assert.equal(call.mock.callCount(), numberOfReads);
});

test('known metadata is read from the registered URI and the work must remain visible after hydration', async t => {
  const uri = 'https://catalog.test/storage/v1/object/public/artworks/active-work.json';
  const item = { ...work(4), metadata_uri_hex: Buffer.from(uri).toString('hex') };
  let visible = true;
  const call = setup(t, url => {
    if (url.pathname === '/rest/v1/ordinary_catalog_receipts') return rows(visible ? [item] : []);
    assert.equal(url.href, uri);
    visible = false;
    return Response.json({ name: 'Verified ink', image: 'ipfs://art' });
  });
  const hidden = await get();
  assert.equal(hidden.code, 503);
  assert.equal(hidden.body.data, undefined);
  visible = true;
  const allowed = await get();
  assert.equal(allowed.code, 200);
  assert.equal(allowed.body.data[0].title, 'Verified ink');
  assert.equal(allowed.body.data[0].metadata_uri, uri);
  assert.equal(call.mock.calls.filter(({ arguments: [url] }) => String(url) === uri).length, 1);
});

test('foreign or malformed receipt evidence never falls back to prototype rows', async t => {
  let item = signed;
  const call = setup(t, url => {
    assert.equal(url.pathname, '/rest/v1/ordinary_catalog_receipts');
    return rows(item ? [item] : []);
  });
  for (const patch of [{ nft_address: buyer }, { core_address: buyer }, { metadata_uri_hex: 'zz' }, { sale_hash: null }]) {
    item = { ...signed, ...patch };
    assert.equal((await get()).code, 503);
  }
  item = null;
  assert.deepEqual((await get()).body.data, []);
  assert.equal((await get({ ...scope, artwork_id: '1' })).code, 404);
  const previousCalls = call.mock.callCount();
  process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA = buyer;
  assert.equal((await get()).code, 503);
  assert.equal(call.mock.callCount(), previousCalls);
});

test('title filters and pagination are applied inside the issuer-scoped data source', async t => {
  setup(t, url => {
    assert.equal(url.pathname, '/rest/v1/ordinary_catalog_receipts');
    assert.equal(url.searchParams.get('catalog_title'), 'imatch.Ink \\(1\\) 50%');
    assert.equal(url.searchParams.get('artwork_id'), 'lt.9');
    return rows([{ ...work(5), catalog_title: 'Ink (1) 50%' }]);
  });
  const page = await readActiveOrdinaryCatalog({ limit: 3, search: 'Ink (1) 50%', before: '9' });
  assert.equal(page.data[0].title, 'Ink (1) 50%');
  assert.equal(page.hasMore, false);
});

test('all receipt entry points share current contract-qualified moderation', async t => {
  const calls = setup(t, url => {
    assert.equal(url.pathname, '/rest/v1/ordinary_catalog_receipts');
    return rows([]);
  });
  assert.deepEqual((await get({ view: 'registration_receipts' })).body.data, []);
  assert.equal((await get({ ...scope, artwork_id: '1' }, provenance)).code, 404);
  assert.deepEqual(await readVisibleArtworkCards(scope.chain_id, ['1'], scope.core_address), []);
  const previous = calls.mock.callCount();
  assert.deepEqual(await readVisibleArtworkCards(scope.chain_id, ['1'], buyer), []);
  assert.equal(calls.mock.callCount(), previous);
});

test('private saved entries and public profile selections hydrate only visible works of the active issuer', async t => {
  const savedRow = (id, workId, core) => ({ id, artwork_id: workId, core_address: core, chain_id: String(scope.chain_id),
    wallet_address: buyer, created_at: '2026-11-27T00:00:00Z' });
  const calls = setup(t, url => {
    if (url.pathname === '/rest/v1/saved_artworks') {
      assert.equal(url.searchParams.get('wallet_address'), 'eq.' + buyer);
      if (url.searchParams.has('artwork_id')) return Response.json([{ artwork_id: '2' }, { artwork_id: '1' }]);
      return Response.json([savedRow('4','1',buyer), savedRow('2','2',scope.core_address), savedRow('1','1',scope.core_address)]);
    }
    assert.equal(url.pathname, '/rest/v1/ordinary_catalog_receipts');
    assert.equal(url.searchParams.get('artwork_id'), 'in.(2,1)');
    return rows([signed]);
  }, { ARTSOUL_SAVED_ENABLED: 'true', SESSION_SECRET: 'private-active-catalog-test-only' });
  assert.equal((await get({}, saved)).code, 401);
  assert.equal(calls.mock.callCount(), 0);
  let cookie;
  setWalletSession({ setHeader(key, value) { if (key === 'Set-Cookie') cookie = value.split(';')[0]; } }, buyer);
  const headers = { cookie, 'x-artsoul-wallet': buyer };
  const page = await get({}, saved, headers);
  assert.equal(page.code, 200);
  assert.deepEqual(page.body.items.map(item => item.artwork?.artwork_id ?? null), [null, null, '1']);
  const ids = await get({ ...scope, artwork_ids: '2,1' }, saved, headers);
  assert.deepEqual(ids.body.artworkIds, ['1']);
  const selection = await readVisibleArtworkCards(scope.chain_id, ['2','1'], scope.core_address);
  assert.deepEqual(selection.map(card => card.id), ['v41:84532:1']);
});
