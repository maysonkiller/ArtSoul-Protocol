import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import artworks from '../src/api/routes/public/artworks.js';
import provenance from '../src/api/routes/public/artwork-provenance.js';

const record = JSON.parse(await readFile(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url)));
const reg = record.registration, mint = record.mintBlockEvidence;
const query = { chain_id: '84532', core_address: record.coreAddress, nft_address: record.nftAddress, artwork_id: reg.artworkId };
const registration = { ...query, chain_id: record.chainId, creator: reg.creator,
  block_number: reg.blockNumber, log_index: reg.logIndex, transaction_hash: reg.transactionHash };
const sale = { token_id: mint.tokenId, auction_id: record.auctionId, first_collector: mint.firstCollector,
  price_wei: '1000000000000000', sale_hash: record.transactionHash, sale_block: record.blockNumber,
  sale_log: record.settlementLogIndex, mint_log: mint.transferLogIndex, mint_time: '2026-11-26T22:00:00Z' };
const emptySale = Object.fromEntries(Object.keys(sale).map(key => [key, null]));
test('complete history and current owner expire together while the verified bid stays visible', async t => {
  const previous = process.env;
  process.env = {...previous,ARTSOUL_ORDINARY_RECEIPTS_ENABLED:'true',ARTSOUL_ACTIVE_ORDINARY_CATALOG:'true',
    ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA:record.coreAddress,ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA:record.nftAddress,
    ARTSOUL_ORDINARY_HISTORY_CHECKPOINT_ENABLED:'true',SUPABASE_URL:'https://receipts.test',SUPABASE_SERVICE_ROLE_KEY:'test'};
  t.after(() => {process.env=previous;});
  const work = {...registration,...sale,open_hash:'0x'+'1'.repeat(64),open_block:63601279,open_log:4,
    open_time:'2026-11-25T21:28:44Z',start_wei:sale.price_wei,duration_seconds:86400,close_log:5,
    payment_deadline:'2026-11-27T21:49:37Z',metadata_uri_hex:'00',catalog_title:null,
    bid_hash:'0x'+'2'.repeat(64),bid_block:64030831,bid_log:1,extended_log:2,bid_time:'2026-11-26T21:20:35Z',
    new_deadline:'2026-11-26T21:38:44Z',history_block:66990498,history_hash:'0x'+'3'.repeat(64),history_time:'2026-12-03T17:46:08Z'};
  let visible=true;
  t.mock.method(globalThis,'fetch',async input => {
    const url=new URL(input);
    assert.equal(url.pathname,'/rest/v1/ordinary_catalog_history_receipts');
    return Response.json(visible?[work]:[],{headers:{'content-range':visible?'0-0/1':'*/0'}});
  });
  const {default: cards}=await import('../src/api/routes/public/artworks.js');
  for (const height of [66990498,null]) {
    work.history_block=height;
    const timeline=(await invoke(provenance)).body;
    const card=(await invoke(cards)).body.data[0];
    assert.equal(timeline.complete,Boolean(height));
    assert.equal(card.ownership_status,height?'verified':'unavailable');
    assert.equal(card.current_owner_address,timeline.roles.current_owner_address);
    assert.equal(card.current_owner_address,height?mint.firstCollector:null);
    assert.equal(timeline.verified_through?.block_number,height??undefined);
    assert.ok(timeline.events.some(e=>e.type==='bid_accepted' && e.price==='0.001'));
    assert.ok(timeline.events.some(e=>e.type==='auction_extended' && e.log_index===2));
  }
  visible=false;
  assert.equal((await invoke(provenance)).code,404);
});
const invoke = async (handler, extra = {}, base = query) => {
  const res = { headers: {}, setHeader(k,v) { this.headers[k] = v; }, status(code) { this.code = code; return this; },
    json(body) { this.body = body; } };
  await handler({ method: 'GET', query: { ...base, ...extra } }, res);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  return res;
};

test('qualified read uses only visible ordinary receipts and preserves incomplete history', async t => {
  const env = { ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true', ARTSOUL_NFT_OWNERSHIP_ENABLED: 'false',
    SUPABASE_URL: 'https://receipts.test', SUPABASE_SERVICE_ROLE_KEY: 'test' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  let rows = [{ ...registration, ...sale }];
  const mock = t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://receipts.test/rest/v1/ordinary_artwork_receipts');
    for (const [key,value] of Object.entries(query)) assert.equal(url.searchParams.get(key), 'eq.' + value);
    assert.equal(url.searchParams.get('limit'), '2');
    return Response.json(rows);
  });
  const card = await invoke(artworks);
  assert.equal(card.code, 200);
  assert.equal(card.body.data[0].mint_transaction_hash, record.transactionHash);
  assert.equal(card.body.data[0].current_owner_address, null);
  assert.equal((await invoke(artworks, { owner: mint.firstCollector })).code, 503);
  const history = await invoke(provenance);
  assert.equal(history.code, 200);
  assert.deepEqual(history.body.roles, { creator_address: reg.creator, first_collector_address: mint.firstCollector, current_owner_address: null });
  assert.deepEqual(history.body.events.map(e => [e.type, e.block_number, e.log_index]), [
    ['artwork_registered',reg.blockNumber,reg.logIndex], ['settlement_completed',record.blockNumber,record.settlementLogIndex]
  ]);
  assert.equal(history.body.events[1].final_price, '0.001');
  assert.equal(history.body.complete, false);
  rows = [{ ...registration, ...emptySale }];
  assert.equal((await invoke(artworks)).body.data[0].minted, null);
  assert.equal((await invoke(provenance)).body.events.length, 1);
  for (const invalid of [[{ ...registration, ...sale, core_address: mint.firstCollector }],
    [{ ...registration, ...sale, mint_log: record.settlementLogIndex }], [{ ...registration, ...emptySale, sale_hash: record.transactionHash }]]) {
    rows = invalid;
    for (const handler of [artworks, provenance]) assert.equal((await invoke(handler)).code, 503);
  }
  rows = [];
  for (const handler of [artworks, provenance]) assert.equal((await invoke(handler)).code, 404);
  const before = mock.mock.callCount();
  for (const handler of [artworks, provenance]) assert.equal((await invoke(handler, { nft_address: mint.firstCollector })).code, 404);
  process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED = 'false';
  for (const handler of [artworks, provenance]) assert.equal((await invoke(handler)).code, 404);
  assert.equal(mock.mock.callCount(), before);
});

test('registration pages are issuer-scoped, bounded and ordered numerically even with a smaller server cap', async t => {
  const env = { ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true', ARTSOUL_NFT_OWNERSHIP_ENABLED: 'false',
    SUPABASE_URL: 'https://receipts.test', SUPABASE_SERVICE_ROLE_KEY: 'test' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  let cap = 7, malformed = false;
  const ids = ['12','10','9','7','5','3','2','1'];
  const mock = t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.pathname !== '/rest/v1/ordinary_artwork_receipts') return Response.json([]);
    assert.equal(url.pathname, '/rest/v1/ordinary_artwork_receipts');
    assert.equal(url.searchParams.get('core_address'), 'eq.' + record.coreAddress);
    assert.equal(url.searchParams.get('nft_address'), 'eq.' + record.nftAddress);
    assert.equal(url.searchParams.get('order'), 'artwork_id.desc');
    assert.equal(url.searchParams.get('limit'), '7');
    assert.equal(options.headers.Prefer, 'count=estimated');
    const cursor = url.searchParams.get('artwork_id')?.slice(3);
    const visible = ids.filter(id => !cursor || BigInt(id) < BigInt(cursor));
    const rows = visible.slice(0,cap).map(id => ({ ...registration, ...emptySale, artwork_id: id }));
    if (malformed) rows.reverse();
    return Response.json(rows, { headers: { 'Content-Range': `0-${rows.length - 1}/${visible.length}` } });
  });
  const list = extra => invoke(artworks, { view: 'registration_receipts', ...extra }, {});
  const normal = await invoke(artworks, { limit: '200' }, {});
  assert.equal(normal.code, 200);
  assert.deepEqual(normal.body.receipt_catalog, { chain_id: record.chainId, core_address: record.coreAddress, nft_address: record.nftAddress });
  assert.equal(normal.body.data.length, 0, 'issuer records never enter the legacy array');
  const first = await list({});
  assert.equal(first.code, 200);
  assert.equal(first.body.next_before_artwork_id, '3');
  assert.deepEqual(first.body.data.map(row => row.artwork_id), ids.slice(0,6));
  const next = await list({ before_artwork_id: '3' });
  assert.deepEqual(next.body.data.map(row => row.artwork_id), ['2','1']);
  assert.equal(next.body.next_before_artwork_id, null);
  cap = 2;
  assert.equal((await list({})).body.next_before_artwork_id, '10');
  malformed = true;
  assert.equal((await list({})).code, 503);
  const count = mock.mock.callCount();
  for (const params of [{ before_artwork_id: '0' }, { before_artwork_id: ['3'] }, { core_address: record.coreAddress }]) {
    assert.equal((await list(params)).code, 400);
  }
  process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED = 'false';
  assert.equal((await list({})).code, 404);
  assert.equal(mock.mock.callCount(), count);
  assert.equal((await invoke(artworks, { limit: '200' }, {})).body.receipt_catalog, undefined);
});

test('verified opening and closing receipts extend a partial timeline without certifying coverage', async t => {
  const env = { ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true', ARTSOUL_ORDINARY_AUCTION_RECEIPTS_ENABLED: 'true',
    ARTSOUL_NFT_OWNERSHIP_ENABLED: 'false', SUPABASE_URL: 'https://receipts.test', SUPABASE_SERVICE_ROLE_KEY: 'test' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [k,v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const auction = {open_hash: '0x9c13f650612551c6a13d0be018ce0cdc44036ba43de0e36e7a8b74f29e45d42d', open_block: 63601279,
    open_log: 4, open_time: '2026-11-25T21:28:44Z', start_wei: '1000000000000000', duration_seconds: 86400,
    close_log: 5, payment_deadline: '2026-11-27T21:49:37Z'};
  let rows = [{...registration, ...sale, ...auction}];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.pathname, '/rest/v1/ordinary_artwork_auction_receipts');
    for (const [key,value] of Object.entries(query)) assert.equal(url.searchParams.get(key), 'eq.' + value);
    return Response.json(rows);
  });
  const {code, body} = await invoke(provenance);
  assert.equal(code, 200);
  assert.deepEqual(body.events.map(e => e.type), ['artwork_registered','auction_started','auction_ended','settlement_completed']);
  assert.deepEqual(body.events.slice(1,3).map(e => [e.transaction_hash,e.block_number,e.log_index]), [
    [auction.open_hash,auction.open_block,auction.open_log], [sale.sale_hash,sale.sale_block,auction.close_log]
  ]);
  assert.equal(body.events[1].start_price, '0.001');
  assert.equal(body.events[2].highest_bidder_address, mint.firstCollector);
  assert.equal(body.complete, false);
  assert.equal(body.roles.current_owner_address, null);
  for (const malformed of [{close_log:sale.mint_log}, {duration_seconds:60}, {open_hash:null},
    {open_time:auction.payment_deadline}, {open_block:registration.block_number-1}, {start_wei:'1000000000000001'}]) {
    rows = [{...registration, ...sale, ...auction, ...malformed}];
    assert.equal((await invoke(provenance)).code, 503);
  }
  rows = [{...registration, ...sale, ...Object.fromEntries(Object.keys(auction).map(key => [key,null]))}];
  assert.equal((await invoke(provenance)).body.events.length, 2);
  rows = [];
  assert.equal((await invoke(provenance)).code, 404);
});
