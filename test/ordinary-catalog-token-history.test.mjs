import assert from 'node:assert/strict';
import test from 'node:test';
import artworks from '../src/api/routes/public/artworks.js';
import provenance from '../src/api/routes/public/artwork-provenance.js';
import { receiptIssuer } from '../src/api/ordinary-artwork-receipts.js';

const hash = n => '0x' + n.toString(16).padStart(64, '0');
const wallet = n => '0x' + n.toString(16).padStart(40, '0');
const time = '2026-11-27T00:00:00Z';
const query = { chain_id: '84532', core_address: receiptIssuer.core, nft_address: receiptIssuer.nft, artwork_id: '8' };
const work = { ...query, chain_id: 84532, creator: wallet(1), block_number: 1, log_index: 1,
  transaction_hash: hash(1), auction_id: '3', token_id: '7', first_collector: wallet(2), price_wei: '1000',
  sale_hash: hash(2), sale_block: 2, sale_log: 3, mint_log: 2, mint_time: time, metadata_uri_hex: '00', catalog_title: null,
  ...Object.fromEntries(['open_hash','open_block','open_log','open_time','start_wei','duration_seconds','close_log','payment_deadline'].map(key => [key, null])),
  token_owner: wallet(4), token_through_block: 15, token_through_hash: hash(15), token_moved: true, transfer_pending: false,
  token_last_block: 4, token_last_log: 3 };
const movements = [
  { block_number: 3, log_index: 2, transaction_hash: hash(3), block_time: time, from_wallet: wallet(2), to_wallet: wallet(3), resale_wei: null },
  { block_number: 4, log_index: 3, transaction_hash: hash(4), block_time: time, from_wallet: wallet(3), to_wallet: wallet(4), resale_wei: '2000000000000000000' }
];
const noCoverage = { token_owner: null, token_through_block: null, token_through_hash: null, token_last_block: null, token_last_log: null };
function setup(t, respond) {
  const saved = process.env;
  process.env = { ...saved, ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true', ARTSOUL_ACTIVE_ORDINARY_CATALOG: 'true',
    ARTSOUL_ORDINARY_HISTORY_CHECKPOINT_ENABLED: 'false', ARTSOUL_ORDINARY_TOKEN_HISTORY_ENABLED: 'true',
    ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: receiptIssuer.core, ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA: receiptIssuer.nft,
    SUPABASE_URL: 'https://receipts.test', SUPABASE_SERVICE_ROLE_KEY: 'test' };
  t.after(() => { process.env = saved; });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.hostname, 'receipts.test');
    for (const [field, value] of Object.entries(query)) assert.equal(url.searchParams.get(field), 'eq.' + value);
    const result = respond(url.pathname.split('/').pop(), url.searchParams.get('select').split(','));
    return result instanceof Response ? result : Response.json(result, { headers: { 'content-range': result.length ? '0-0/1' : '*/0' } });
  });
}
async function get(handler) {
  const response = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
  await handler({ method: 'GET', query }, response);
  return response;
}

test('a later owner, gift and paid resale appear consistently without claiming general auction history', async t => {
  setup(t, (view, fields) => {
    assert.equal(view, 'ordinary_catalog_token_asof');
    return [{ ...work, ...(fields.includes('token_movements') && { token_movements: movements }) }];
  });
  const card = (await get(artworks)).body.data[0];
  assert.equal(card.auction_winner_address, wallet(2));
  assert.equal(card.current_owner_address, wallet(4));
  assert.equal(card.ownership_block, 15);
  const history = (await get(provenance)).body;
  assert.equal(history.roles.current_owner_address, wallet(4));
  assert.equal(history.roles.first_collector_address, wallet(2));
  assert.equal(history.complete, false);
  assert.deepEqual(history.truncated_sources, ['lifecycle']);
  assert.deepEqual(history.token_verified_through, { block_number: 15, block_hash: hash(15) });
  assert.deepEqual(history.events.map(e => [e.type,e.log_index]), [
    ['artwork_registered',1], ['settlement_completed',3], ['nft_transferred',2],
    ['resale_completed',2], ['nft_transferred',3] ]);
  assert.equal(history.events[3].price, '2');
});

test('a stale observation or missing optional projection keeps independently verified receipts', async t => {
  let missing = false, hidden = false;
  setup(t, (view, fields) => {
    if (missing && view === 'ordinary_catalog_token_asof') return Response.json({ code: 'PGRST205' }, { status: 404 });
    if (missing) assert.equal(view, 'ordinary_catalog_receipts');
    return hidden ? [] : [{ ...work, ...noCoverage, ...(fields.includes('token_movements') && { token_movements: [] }) }];
  });
  for (const state of [false, true]) {
    missing = state;
    const { code, body } = await get(provenance);
    assert.equal(code, 200);
    assert.equal(body.roles.current_owner_address, null);
    assert.deepEqual(body.events.map(e => e.type), ['artwork_registered', 'settlement_completed']);
  }
  hidden = true;
  assert.equal((await get(provenance)).code, 404);
});

test('a later known transfer preserves past events and withholds the current owner until verified', async t => {
  let atMint = false;
  setup(t, (_view, fields) => [{ ...work, transfer_pending: true,
    ...(atMint && { token_owner: wallet(2), token_last_block: 2, token_last_log: 2 }),
    ...(fields.includes('token_movements') && { token_movements: atMint ? [] : movements }) }]);
  for (const mintOnly of [false, true]) {
    atMint = mintOnly;
    const card = (await get(artworks)).body.data[0];
    assert.equal(card.current_owner_address, null);
    assert.equal(card.auction_winner_address, wallet(2));
    const { code, body } = await get(provenance);
    assert.equal(code, 200);
    assert.equal(body.roles.current_owner_address, null);
    assert.equal(body.complete, false);
    assert.equal(body.token_verified_through.block_number, 15);
    assert.deepEqual(body.truncated_sources, ['lifecycle','transfers']);
    assert.equal(body.events.filter(e => e.type === 'nft_transferred').length, atMint ? 0 : 2);
  }
});

test('a discontinuity is rejected; capped movements never certify complete ownership history', async t => {
  let bulk = false;
  setup(t, () => {
    if (!bulk) return [{ ...work, token_movements: [movements[1]] }];
    const items = Array.from({ length: 201 }, (_,i) => ({ ...movements[0], from_wallet: wallet(i + 2), to_wallet: wallet(i + 3),
      transaction_hash: hash(i + 3), block_number: i + 3 }));
    return [{ ...work, token_last_block: 300, token_last_log: 1, token_through_block: 500,
      token_owner: wallet(990), token_movements: items }];
  });
  assert.equal((await get(provenance)).code, 503);
  bulk = true;
  const { code, body } = await get(provenance);
  assert.equal(code, 200);
  assert.equal(body.events.filter(e => e.type === 'nft_transferred').length, 200);
  assert.equal(body.roles.current_owner_address, wallet(990));
  assert.deepEqual(body.truncated_sources, ['lifecycle','transfers']);
});
