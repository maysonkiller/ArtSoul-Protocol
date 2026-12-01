const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { parseEther } = require('ethers');

const CHAIN = 84532;
const CREATOR = `0x${'ab'.repeat(20)}`;
const COLLECTOR = `0x${'cd'.repeat(20)}`;
const TIMESTAMP = '2026-09-21T12:00:00.000Z';

const numericColumns = new Set(['artwork_id', 'auction_id', 'token_id', 'active_auction_id',
  'canonical_floor', 'start_price', 'current_bid', 'winning_bid', 'final_price', 'bid_amount',
  'price', 'floor_price', 'settled_volume_wei']);

// Uncast PostgreSQL NUMERIC values reach JSON.parse as JSON numbers. A
// PostgREST text cast emits a quoted decimal and preserves all its digits.
function postgrestProjection(path, rows) {
  const query = new URLSearchParams(path.split('?')[1]);
  const columns = query.get('select').split(',');
  return rows.map(row => Object.fromEntries(columns.flatMap(column => {
    const [key, cast] = column.split('::');
    const value = row[key];
    if (value === undefined) return [];
    if (!numericColumns.has(key) || value === null) return [[key, value]];
    return [[key, cast === 'text' ? String(value) : JSON.parse(String(value))]];
  })));
}

function endpoint(name, amount, bidAmounts = [amount], configure, requests = []) {
  const rows = {
    v41_artworks: [{ chain_id: CHAIN, artwork_id: '28', creator: CREATOR,
      metadata_uri: 'https://metadata.example/28.json', minted: true, token_id: '400',
      canonical_floor: amount, active_auction_id: null, block_number: 100,
      transaction_hash: '0xregistration', indexed_at: TIMESTAMP, last_updated_at: TIMESTAMP }],
    v41_auctions: [{ chain_id: CHAIN, auction_id: '63', artwork_id: '28', status: 'settled',
      start_price: amount, end_time: TIMESTAMP, current_bid: amount, current_bidder: COLLECTOR,
      winner: COLLECTOR, winning_bid: amount, settlement_deadline: TIMESTAMP,
      final_price: amount, token_id: '400' }],
    v41_bids: bidAmounts.map((value, index) => ({ chain_id: CHAIN, auction_id: '63', artwork_id: '28',
      bidder: COLLECTOR, bid_amount: value, block_number: 90 + index, log_index: 0,
      transaction_hash: `0xbid${index}`, indexed_at: TIMESTAMP })),
    v41_settlements: [{ chain_id: CHAIN, artwork_id: '28', settlement_status: 'completed',
      winner: COLLECTOR, token_id: '400', block_number: 100, log_index: 0, indexed_at: TIMESTAMP }],
    v41_floor_history: [{ chain_id: CHAIN, artwork_id: '28', floor_price: amount, block_number: 100 }],
    v41_resale_listings: [{ chain_id: CHAIN, token_id: '400', active: true, price: amount, seller: COLLECTOR }],
    v41_public_metrics: [{ chain_id: CHAIN, artists_onboarded: '1', auctions_completed: '1',
      unique_collectors: '1', settled_volume_wei: amount, last_updated_block: '100', updated_at: TIMESTAMP }]
  };
  configure?.(rows);
  const source = fs.readFileSync(`src/api/routes/public/${name}.js`, 'utf8')
    .replace(/^import[^\n]*\n/gm, '')
    .replace('export default async function handler', 'this.handler = async function handler')
    .replace(/^export (?!default)/gm, '');
  const context = vm.createContext({
    setTimeout, clearTimeout,
    process: { env: {} }, console: { warn() {}, error() {}, log() {} },
    allowMethods: () => true,
    PUBLIC_PROFILE_SOURCE: 'public_profile_content',
    readNftOwnershipConfig: () => null,
    readNftOwnershipBoundary: async () => null,
    readNftOwnership: async () => null,
    readArtworkAuraKinds: async () => new Map(),
    readNftHistory: async () => null,
    recheckNftOwnership: async () => null,
    readWithNftOwnershipRetry: operation => operation(),
    sendError: (res, error) => res.status(500).json({ error: error.message }),
    supabaseRest: async path => {
      requests.push(path);
      return postgrestProjection(path, rows[path.split('?')[0]] || []);
    },
    validateArtworkId: value => String(value || '').trim() || null,
    getModerationAccess: async () => ({ canModerate: false }),
    readArtworkMetadata: async () => ({ name: 'Exact amount fixture', image: 'https://images.example/28.png' })
  });
  const valuation = fs.readFileSync('src/features/artwork/ai-valuation-values.js', 'utf8').replace(/^export /gm, '');
  vm.runInContext(`${valuation}\n${source}`, context);
  return async query => {
    const response = { statusCode: 200,
      setHeader() {}, status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; } };
    await context.handler({ method: 'GET', query }, response);
    assert.equal(response.statusCode, 200, response.body?.error);
    return response.body;
  };
}

const amounts = [
  ['0', '0'],
  ['1', '0.000000000000000001'],
  ['999999999999', '0.000000999999999999'],
  ['10000000000000001', '0.010000000000000001'],
  ['123456789012345678', '0.123456789012345678'],
  ['1000000000000000001', '1.000000000000000001'],
  ['123456789012345678901234567890', '123456789012.34567890123456789']
];

test('catalog and detail choose the last floor log in a block and preserve newer artwork prices', async () => {
  const latest = '1000000000000000001';
  for (const [artworkBlock, artworkFloor] of [[99, '1'], [101, latest]]) {
    const requests = [];
    const artworks = endpoint('artworks', '1', [], rows => {
      Object.assign(rows.v41_artworks[0], {last_updated_block: artworkBlock, canonical_floor: artworkFloor});
      const floor = rows.v41_floor_history[0];
      Object.assign(floor, {log_index: 1, floor_price: '5'});
      rows.v41_floor_history.push({...floor, log_index: 3, floor_price: artworkBlock === 99 ? latest : '7'});
    }, requests);
    for (const query of [{chain_id: CHAIN}, {chain_id: CHAIN, artwork_id: '28'}]) {
      const result = await artworks(query);
      assert.equal(result.data[0].canonical_floor, '1.000000000000000001');
      assert.equal(result.data[0].floor_price, result.data[0].canonical_floor);
    }
    const history = requests.filter(path => path.startsWith('v41_floor_history?'));
    assert.equal(history.length, 2);
    for (const path of history) {
      const params = new URLSearchParams(path.split('?')[1]);
      assert.equal(params.get('order'), 'block_number.desc,log_index.desc');
      assert.ok(params.get('select').split(',').includes('log_index'));
    }
  }
});

for (const [wei, eth] of amounts) {
  test(`public auction amounts preserve ${wei} wei through exact decimal serialization`, async () => {
    const live = await endpoint('auction-live', wei)({ chain_id: String(CHAIN), auction_id: '63' });
    for (const key of ['start_price', 'current_bid', 'highest_bid']) {
      assert.equal(live.auction[key], eth, `live ${key}`);
      assert.equal(parseEther(live.auction[key]), BigInt(wei));
    }
    assert.equal(live.bids[0].bid_amount, eth);
    assert.equal(live.bids[0].bid_amount_wei, wei);

    const artworks = endpoint('artworks', wei);
    const list = await artworks({ chain_id: String(CHAIN) });
    assert.equal(list.public_metrics.settled_volume_eth, eth);
    const direct = await artworks({ chain_id: String(CHAIN), artwork_id: '28' });
    for (const card of [list.data[0], direct.data[0]]) {
      for (const key of ['start_price', 'creator_value', 'current_bid', 'highest_bid', 'canonical_floor', 'floor_price', 'sale_price']) {
        assert.equal(card[key], eth, `artwork ${key}`);
        assert.equal(parseEther(card[key]), BigInt(wei));
      }
    }
    assert.equal(direct.data[0].bids[0].bid_amount, eth);
    assert.equal(direct.data[0].bids[0].bid_amount_wei, wei);
  });
}

test('zero projections retain exact winning bid, floor and token fallbacks on both artwork paths', async () => {
  const value = '10000000000000001', expectedEth = '0.010000000000000001';
  const configure = rows => {
    Object.assign(rows.v41_auctions[0], {current_bid: '0', start_price: '0'});
    Object.assign(rows.v41_artworks[0], {canonical_floor: '0', token_id: '0'});
    rows.v41_floor_history[0].floor_price = '0';
  };
  const live = await endpoint('auction-live', value, [], configure)({chain_id: CHAIN, auction_id: '63'});
  assert.equal(live.auction.current_bid, expectedEth);
  const artworks = endpoint('artworks', value, [], configure);
  for (const result of [await artworks({chain_id: CHAIN}), await artworks({chain_id: CHAIN, artwork_id: '28'})]) {
    const card = result.data[0];
    assert.equal(card.current_bid, expectedEth);
    assert.equal(card.start_price, '0');
    assert.equal(card.creator_value, expectedEth);
    assert.equal(card.floor_price, expectedEth);
    assert.equal(card.token_id, '400');
    assert.equal(card.sale_price, expectedEth);
  }
});

test('adjacent large protocol IDs survive the live response and identify the latest auction', async () => {
  const previous = '10000000000000000', latest = '10000000000000001', work = '10000000000000003';
  const configure = rows => {
    for (const table of Object.values(rows)) {
      for (const row of table) if ('artwork_id' in row) row.artwork_id = work;
    }
    rows.v41_auctions[0].auction_id = latest;
    rows.v41_bids[0].auction_id = latest;
  };
  const live = await endpoint('auction-live', '1', ['1'], configure)({chain_id: CHAIN, auction_id: latest});
  for (const entity of [live.auction, live.bids[0]]) {
    assert.equal(entity.auction_id, latest);
    assert.equal(entity.artwork_id, work);
  }
  const artworks = endpoint('artworks', '1', ['1'], rows => {
    configure(rows);
    rows.v41_auctions.unshift({...rows.v41_auctions[0], auction_id: previous, start_price: '5'});
  });
  for (const result of [await artworks({chain_id: CHAIN}), await artworks({chain_id: CHAIN, artwork_id: work})]) {
    assert.equal(result.data[0].auction_id, latest);
    assert.equal(result.data[0].start_price, '0.000000000000000001');
  }
});

test('public bid history preserves the exact absolute and ceiling-rounded percentage increment', async () => {
  // Golden values from the existing rule max(0.01 ETH, ceil(2.5%)). The
  // percentage case crosses a one-wei rounding boundary at 0.4 ETH + 1 wei.
  for (const [previous, next, increment] of [
    ['123456789012345678', '133456789012345678', 10000000000000000n],
    ['400000000000000001', '410000000000000002', 10000000000000001n]
  ]) {
    for (const name of ['auction-live', 'artworks']) {
      const response = await endpoint(name, next, [previous, next])({ chain_id: String(CHAIN), artwork_id: '28', auction_id: '63' });
      const bids = name === 'auction-live' ? response.bids : response.data[0].bids;
      const exact = new Map(bids.map(bid => [bid.bid_amount_wei, parseEther(bid.bid_amount)]));
      assert.equal(exact.get(previous), BigInt(previous));
      assert.equal(exact.get(next), BigInt(next));
      assert.equal(exact.get(next) - exact.get(previous), increment);
    }
  }
});
