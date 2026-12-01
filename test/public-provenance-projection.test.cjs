// Phase A6 provenance regression coverage for the public projection API.
// Every NFT surface derives Creator / First Collector / Owner from this
// payload, so the canon invariants are asserted here behaviorally:
//   * auction_winner_address (First Collector source) exists ONLY after a
//     COMPLETED settlement — a settlement_pending winner must never leak;
//   * current_owner_address is indexer-backed (settlement -> resale history ->
//     active listing) and never fabricated for unminted or partially indexed
//     artworks;
//   * (chain_id, artwork_id) / (chain_id, token_id) identities stay chain
//     scoped — legacy Ethereum Sepolia rows never merge with Base Sepolia rows
//     that share a protocol id;
//   * hidden works stay out of public list responses;
//   * missing metadata degrades to a placeholder card without inventing
//     provenance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { sendError } = require('../src/api/backend.js');
const { assertWarmProjectionReads } = require('./helpers/warm-projection-reads.cjs');

const FUTURE_ISO = '2099-01-01T00:00:00.000Z';
const ETH = '000000000000000000'; // 1 ETH in wei = '1' + ETH

const CREATOR = '0xCafe000000000000000000000000000000000001';
const BIDDER = '0xBead000000000000000000000000000000000002';
const PENDING_WINNER = '0xFace000000000000000000000000000000000003';
const FIRST_COLLECTOR = '0xF00d000000000000000000000000000000000004';
const DEFAULTED_WINNER = '0xDead000000000000000000000000000000000005';
const RESALE_BUYER_1 = '0xBb01000000000000000000000000000000000006';
const RESALE_BUYER_2 = '0xBb02000000000000000000000000000000000007';
const LEGACY_COLLECTOR = '0x1e9a000000000000000000000000000000000008';
const GENERATED_NAME_CREATOR = '0xGen0000000000000000000000000000000000009';
const CREATOR_AVATAR = 'https://cdn.example/soulpainter-avatar.png';

function artworkRow(overrides = {}) {
  return {
    chain_id: 84532,
    creator: CREATOR,
    metadata_uri: 'https://example.test/meta.json',
    minted: false,
    token_id: '',
    canonical_floor: '0',
    active_auction_id: '',
    block_number: 100,
    transaction_hash: '0xregister',
    indexed_at: FUTURE_ISO,
    last_updated_at: FUTURE_ISO,
    ...overrides
  };
}

const FIXTURES = {
  v41_artworks: [
    // 1: registered, never auctioned
    artworkRow({ artwork_id: '1' }),
    // 2: live auction with bids
    artworkRow({ artwork_id: '2', active_auction_id: '20' }),
    // 3: auction ended, settlement window open (winner known, NOT settled)
    artworkRow({ artwork_id: '3', active_auction_id: '30' }),
    // 4: settled + minted primary sale
    artworkRow({ artwork_id: '4', minted: true, token_id: '400', canonical_floor: `2${ETH}` }),
    // 5: minted, actively listed for resale by its First Collector
    artworkRow({ artwork_id: '5', minted: true, token_id: '500', canonical_floor: `1${ETH}` }),
    // 6: minted, two completed resales, not currently listed
    artworkRow({ artwork_id: '6', minted: true, token_id: '600', canonical_floor: `1${ETH}` }),
    // 7: minted but settlement/resale rows not indexed yet
    artworkRow({ artwork_id: '7', minted: true, token_id: '700' }),
    // 8: metadata unreachable
    artworkRow({ artwork_id: '8', metadata_uri: 'https://example.test/missing.json' }),
    // 9: hidden by moderation
    artworkRow({ artwork_id: '9' }),
    // Legacy Ethereum Sepolia record sharing protocol id 4 with the Base row
    artworkRow({ chain_id: 11155111, artwork_id: '4', minted: true, token_id: '400' }),
    // 10: creator whose profile username is auto-generated (not public)
    artworkRow({ artwork_id: '10', creator: GENERATED_NAME_CREATOR })
  ],
  v41_auctions: [
    {
      chain_id: 84532, auction_id: '20', artwork_id: '2', status: 'active',
      start_price: `1${ETH}`, end_time: FUTURE_ISO, current_bid: `1500000000000000000`,
      current_bidder: BIDDER, winner: null, winning_bid: '0',
      settlement_deadline: null, final_price: '0', token_id: ''
    },
    {
      chain_id: 84532, auction_id: '30', artwork_id: '3', status: 'settlement_pending',
      start_price: `1${ETH}`, end_time: '2020-01-01T00:00:00.000Z',
      current_bid: `2${ETH}`, current_bidder: PENDING_WINNER, winner: PENDING_WINNER,
      winning_bid: `2${ETH}`, settlement_deadline: FUTURE_ISO, final_price: '0', token_id: ''
    },
    {
      chain_id: 84532, auction_id: '39', artwork_id: '4', status: 'defaulted',
      start_price: `1${ETH}`, end_time: '2020-01-01T00:00:00.000Z',
      current_bid: `2${ETH}`, current_bidder: DEFAULTED_WINNER, winner: DEFAULTED_WINNER,
      winning_bid: `2${ETH}`, settlement_deadline: '2020-01-02T00:00:00.000Z',
      final_price: '0', token_id: ''
    },
    {
      chain_id: 84532, auction_id: '40', artwork_id: '4', status: 'settled',
      start_price: `1${ETH}`, end_time: '2020-01-03T00:00:00.000Z',
      current_bid: `2${ETH}`, current_bidder: FIRST_COLLECTOR, winner: FIRST_COLLECTOR,
      winning_bid: `2${ETH}`, settlement_deadline: null, final_price: `2${ETH}`, token_id: '400'
    }
  ],
  v41_bids: [
    {
      chain_id: 84532, auction_id: '20', artwork_id: '2', bidder: BIDDER,
      bid_amount: `1500000000000000000`, block_number: 120, log_index: 2,
      transaction_hash: '0xbid', indexed_at: FUTURE_ISO
    }
  ],
  v41_settlements: [
    // Settlement window is open for artwork 3: row exists but is NOT completed.
    {
      chain_id: 84532, auction_id: '30', artwork_id: '3', settlement_status: 'pending',
      winner: PENDING_WINNER, token_id: '', block_number: 130, log_index: 1, indexed_at: FUTURE_ISO
    },
    // Artwork 4 once defaulted before the successful settlement.
    {
      chain_id: 84532, auction_id: '39', artwork_id: '4', settlement_status: 'defaulted',
      winner: DEFAULTED_WINNER, token_id: '', block_number: 140, log_index: 1, indexed_at: FUTURE_ISO
    },
    {
      chain_id: 84532, auction_id: '40', artwork_id: '4', settlement_status: 'completed',
      winner: FIRST_COLLECTOR, token_id: '400', block_number: 150, log_index: 1, indexed_at: FUTURE_ISO
    },
    {
      chain_id: 84532, auction_id: '50', artwork_id: '5', settlement_status: 'completed',
      winner: FIRST_COLLECTOR, token_id: '500', block_number: 151, log_index: 1, indexed_at: FUTURE_ISO
    },
    {
      chain_id: 84532, auction_id: '60', artwork_id: '6', settlement_status: 'completed',
      winner: FIRST_COLLECTOR, token_id: '600', block_number: 152, log_index: 1, indexed_at: FUTURE_ISO
    },
    // Legacy chain settlement for the SAME protocol artwork id 4.
    {
      chain_id: 11155111, auction_id: '40', artwork_id: '4', settlement_status: 'completed',
      winner: LEGACY_COLLECTOR, token_id: '400', block_number: 90, log_index: 1, indexed_at: FUTURE_ISO
    }
  ],
  v41_resale_listings: [
    { chain_id: 84532, token_id: '500', active: true, price: `3${ETH}`, seller: FIRST_COLLECTOR, last_updated_block: 220 },
    { chain_id: 84532, token_id: '600', active: false, price: `3${ETH}`, seller: FIRST_COLLECTOR, last_updated_block: 230 }
  ],
  v41_resale_history: [
    {
      chain_id: 84532, token_id: '600', buyer: RESALE_BUYER_1, seller: FIRST_COLLECTOR,
      block_number: 200, log_index: 1, indexed_at: FUTURE_ISO
    },
    // Later resale: Owner moves on, First Collector must not.
    {
      chain_id: 84532, token_id: '600', buyer: RESALE_BUYER_2, seller: RESALE_BUYER_1,
      block_number: 210, log_index: 1, indexed_at: FUTURE_ISO
    }
  ],
  v41_floor_history: [],
  v41_trust_signals: [],
  artwork_social_signals: [],
  artwork_moderation_visibility: [
    { chain_id: 84532, artwork_id: '9', hidden: true }
  ],
  public_profile_content: [
    {
      wallet_address: CREATOR.toLowerCase(),
      username: 'soulpainter',
      avatar_url: CREATOR_AVATAR,
      bio: 'private-ish text that must never reach cards',
      twitter_handle: 'leak',
      discord_username: 'leak#1'
    },
    { wallet_address: GENERATED_NAME_CREATOR.toLowerCase(), username: 'User1a2b' },
    { wallet_address: FIRST_COLLECTOR.toLowerCase(), username: 'first collector', avatar_url: 'https://cdn.example/first.png', email: 'private@example.test', discord_id: 'private-id' },
    { wallet_address: RESALE_BUYER_2.toLowerCase(), username: 'current owner', avatar_url: 'https://cdn.example/owner.png', twitter_id: 'private-id' },
    { wallet_address: PENDING_WINNER.toLowerCase(), username: 'pending bidder', avatar_url: 'https://cdn.example/pending.png' },
    { wallet_address: LEGACY_COLLECTOR.toLowerCase(), username: 'legacy collector' }
  ]
};

function fixtureRows(path, fixtures) {
  const [table, rawQuery] = String(path).split('?'), query = new URLSearchParams(rawQuery);
  let rows = [...(fixtures[table] || [])];
  for (const key of ['chain_id', 'artwork_id', 'token_id', 'wallet_address']) {
    const filter = query.get(key);
    if (filter?.startsWith('eq.')) rows = rows.filter(row => String(row[key]) === filter.slice(3));
    if (filter?.startsWith('in.(')) {
      const accepted = filter.slice(4, -1).split(',');
      rows = rows.filter(row => accepted.includes(String(row[key]).toLowerCase()));
    }
  }
  const order = query.get('order');
  if (order) rows.sort((a,b) => {
    for (const term of order.split(',')) {
      const [field,direction] = term.split('.');
      const difference = Number(a[field] || 0) - Number(b[field] || 0);
      if (difference) return direction === 'desc' ? -difference : difference;
    }
    return 0;
  });
  return rows.slice(0, Number(query.get('limit')) || rows.length);
}

function loadHandler({ fixtures = FIXTURES, calls = [], tableRead, metadataRead } = {}) {
  const supabaseRest = async path => {
    calls.push(path);
    const override = await tableRead?.(path);
    return override === undefined ? fixtureRows(path, fixtures) : override;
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
    sendError,
    supabaseRest,
    validateArtworkId: (value) => { const s = String(value ?? '').trim(); return s || null; },
    getModerationAccess: async () => ({ canModerate: false }),
    readArtworkMetadata: metadataRead || (async (url) => String(url).includes('missing')
      ? {}
      : { name: 'Fixture Art', image: 'https://img.test/a.png' }),
    fetch: async (url) => String(url).includes('missing')
      ? { ok: false, json: async () => ({}) }
      : { ok: true, json: async () => ({ name: 'Fixture Art', image: 'https://img.test/a.png' }) },
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    Buffer,
    console: { warn() {}, error() {}, log() {} },
    process: { env: {} }
  });
  vm.runInContext(fs.readFileSync('src/features/artwork/ai-valuation-values.js', 'utf8').replace(/^export /gm, '') + '\n' + source, context);
  return context.handler;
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

async function projectCards(query = {}, options) {
  const handler = loadHandler(options);
  const res = fakeRes();
  await handler({ query }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body;
}

function cardById(body, id) {
  const card = body.data.find(item => item.id === id);
  assert.ok(card, `card ${id} present in public payload`);
  return card;
}

test('registered artwork exposes Creator only — no owner, no First Collector', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:1');
  assert.equal(card.status, 'registered');
  assert.equal(card.creator, CREATOR);
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
  assert.equal(card.minted, false);
});

test('active auction with bids never exposes a First Collector or Owner', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:2');
  assert.equal(card.status, 'auction');
  assert.equal(card.current_bidder, BIDDER);
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
});

test('settlement window winner is NOT promoted to First Collector before completion', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:3');
  assert.equal(card.status, 'settlement_pending');
  // v41_auctions.winner and a non-completed settlement row both exist, yet the
  // provenance fields consumed by every surface must stay empty.
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
  assert.equal(card.minted, false);
});

test('completed settlement establishes First Collector = Owner, ignoring the defaulted attempt', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:4');
  assert.equal(card.status, 'sold');
  assert.equal(card.minted, true);
  assert.equal(card.token_id, '400');
  assert.equal(card.auction_winner_address, FIRST_COLLECTOR);
  assert.notEqual(card.auction_winner_address, DEFAULTED_WINNER);
  assert.equal(card.current_owner_address, FIRST_COLLECTOR);
});

test('active resale listing keeps Owner = seller and First Collector stable', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:5');
  assert.equal(card.status, 'for_sale');
  assert.equal(card.sale_price, '3');
  assert.equal(card.resale_seller, FIRST_COLLECTOR);
  assert.equal(card.resale_updated_block, 220);
  assert.equal(card.auction_winner_address, FIRST_COLLECTOR);
  assert.equal(card.current_owner_address, FIRST_COLLECTOR);
});

test('completed resales move Owner to the latest buyer while First Collector never changes', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:6');
  assert.equal(card.status, 'sold');
  assert.equal(card.auction_winner_address, FIRST_COLLECTOR);
  assert.equal(card.current_owner_address, RESALE_BUYER_2);
  assert.equal(card.sale_price, '0', 'inactive listings never expose a price for purchase');
  assert.equal(card.resale_updated_block, 230, 'eventless cancellation carries its observed block');
});

test('owner filter matches indexer-backed ownership, not creators or sellers', async () => {
  const body = await projectCards({ owner: RESALE_BUYER_2 });
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].id, 'v41:84532:6');
});

test('minted artwork with missing settlement projection degrades to no owner instead of fabricating one', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:7');
  assert.equal(card.status, 'sold');
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
});

test('legacy Ethereum Sepolia record stays chain-scoped and never merges by protocol id', async () => {
  const body = await projectCards();
  const baseCard = cardById(body, 'v41:84532:4');
  const legacyCard = cardById(body, 'v41:11155111:4');
  assert.equal(legacyCard.network, 'sepolia');
  assert.equal(baseCard.network, 'baseSepolia');
  assert.equal(legacyCard.auction_winner_address, LEGACY_COLLECTOR);
  assert.equal(legacyCard.current_owner_address, LEGACY_COLLECTOR);
  // The Base-chain card must be untouched by the legacy settlement.
  assert.equal(baseCard.auction_winner_address, FIRST_COLLECTOR);
});

test('missing metadata yields a placeholder card without invented provenance', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:8');
  assert.equal(card.title, 'Artwork #8');
  assert.equal(card.media_type, 'unknown');
  assert.equal(card.media_url, '');
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
});

test('hidden artwork is excluded from the public list and reported as suppressed', async () => {
  const body = await projectCards();
  assert.ok(!body.data.some(card => card.id === 'v41:84532:9'), 'hidden card absent');
  assert.ok(body.suppressed_artwork_ids.includes('v41:84532:9'));
});

test('hidden artwork direct lookup stays suppressed for non-staff viewers', async () => {
  const body = await projectCards({ artwork_id: '9' });
  assert.equal(body.data.length, 0);
  assert.ok(body.suppressed_artwork_ids.includes('v41:84532:9'));
});

test('warm public reads respect chain-specific hides and fail closed on malformed visibility', async () => {
  const id = 'v41:11155111:4';
  for (const query of [{}, { id }]) {
    const fixtures = structuredClone(FIXTURES);
    const decision = { chain_id: 11155111, artwork_id: '4', hidden: false };
    fixtures.artwork_moderation_visibility.push(decision);
    const handler = loadHandler({ fixtures });
    const read = async (status) => {
      const res = fakeRes();
      await handler({ query }, res);
      assert.equal(res.statusCode, status);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      return res.body;
    };

    cardById(await read(200), id);
    decision.hidden = true;
    const hidden = await read(200);
    assert.ok(hidden.suppressed_artwork_ids.includes(id));
    assert.ok(hidden.data.every(card => card.id !== id));
    if (!query.id) cardById(hidden, 'v41:84532:4');

    decision.hidden = null;
    const unavailable = await read(503);
    assert.equal(unavailable.error, 'ARTWORKS_UNAVAILABLE');
    assert.equal(unavailable.data, undefined);

    decision.hidden = false;
    const restored = await read(200);
    cardById(restored, id);
    assert.ok(!restored.suppressed_artwork_ids.includes(id));
  }
});

test('cards carry the creator public nickname from one batched profiles lookup', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:1');
  assert.equal(card.creator_name, 'soulpainter');
  // Only the public display name is exposed — no other profile fields leak.
  for (const field of ['bio', 'twitter_handle', 'discord_username', 'avatar_url', 'creator_avatar_url', 'username', 'ownership_profiles']) {
    assert.equal(field in card, false, `${field} must not leak into public cards`);
  }
});

test('an exact artwork read carries the public creator identity for its first ownership paint', async () => {
  const body = await projectCards({ id: '1' });
  const card = cardById(body, 'v41:84532:1');

  assert.equal(card.creator_name, 'soulpainter');
  assert.equal(card.creator_avatar_url, CREATOR_AVATAR);
  for (const field of ['bio', 'twitter_handle', 'discord_username', 'avatar_url', 'username']) {
    assert.equal(field in card, false, `${field} must not leak into an exact artwork response`);
  }
});

test('auto-generated usernames never surface as creator attribution', async () => {
  const body = await projectCards();
  const card = cardById(body, 'v41:84532:10');
  assert.equal(card.creator_name, null);
});

test('an exact resale artwork returns only its three public ownership identities in one batch',async()=>{
  const calls=[];
  const card=cardById(await projectCards({id:'6'},{calls}),'v41:84532:6');
  const addresses=[CREATOR,FIRST_COLLECTOR,RESALE_BUYER_2].map(address=>address.toLowerCase()).sort();
  assert.deepEqual(Object.keys(card.ownership_profiles).sort(),addresses);
  assert.equal(card.ownership_profiles[FIRST_COLLECTOR.toLowerCase()].username,'first collector');
  assert.equal(card.ownership_profiles[RESALE_BUYER_2.toLowerCase()].avatar_url,'https://cdn.example/owner.png');
  for(const [wallet,profile] of Object.entries(card.ownership_profiles)){
    assert.deepEqual(Object.keys(profile).sort(),['avatar_url','username','wallet_address']);
    assert.equal(profile.wallet_address,wallet);
  }
  const reads=calls.filter(path=>path.startsWith('public_profile_content?'));
  assert.equal(reads.length,1);
  const query=new URLSearchParams(reads[0].split('?')[1]);
  assert.equal(query.get('select'),'wallet_address,username,avatar_url');
  assert.equal(query.get('limit'),'3');
  assert.deepEqual(query.get('wallet_address').slice(4,-1).split(',').sort(),addresses);
});

test('warm feed and exact caches refresh hidden/restored profile content without rebuilding lifecycle data', async () => {
  for (const query of [{}, { id: '6' }, { id: 'v41:11155111:4' }]) {
    const fixtures = structuredClone(FIXTURES), calls = [];
    const handler = loadHandler({ fixtures, calls });
    const read = async () => {
      const res = fakeRes();
      await handler({ query }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      return res.body;
    };
    const id = query.id === 'v41:11155111:4' ? query.id : 'v41:84532:6';
    const original = cardById(await read(), id);
    const scope = query.id ? [original] : fixtures.v41_artworks;
    assert.equal(original.creator_name, 'soulpainter');
    const lifecycleCalls = calls.filter(path => path.startsWith('v41_'));
    assert.equal(calls.filter(path => path.startsWith('public_profile_content?')).length, 1, 'a fresh projection reads identities only once');
    const originalProfiles = structuredClone(fixtures.public_profile_content);
    fixtures.public_profile_content = fixtures.public_profile_content.map(row => ({ ...row, username: null, avatar_url: null }));
    calls.length = 0;
    const hidden = cardById(await read(), id);
    assert.equal(hidden.creator_name, null);
    assert.equal(original.creator_name, 'soulpainter', 'refresh never mutates an already returned response');
    assertWarmProjectionReads(calls, scope);
    assert.equal(hidden.current_owner_address, original.current_owner_address);
    assert.equal(hidden.status, original.status);
    if (query.id) {
      assert.equal(hidden.creator_avatar_url, null);
      assert.deepEqual(Object.keys(hidden.ownership_profiles), Object.keys(original.ownership_profiles));
      for (const profile of Object.values(hidden.ownership_profiles)) {
        assert.equal(profile.username, null);
        assert.equal(profile.avatar_url, null);
      }
    } else {
      assert.equal('ownership_profiles' in hidden, false);
      assert.equal('creator_avatar_url' in hidden, false);
    }
    fixtures.public_profile_content = originalProfiles;
    calls.length = 0;
    const restored = cardById(await read(), id);
    assert.equal(restored.creator_name, 'soulpainter');
    if (query.id) assert.equal(restored.creator_avatar_url, CREATOR_AVATAR);
    assertWarmProjectionReads(calls, scope);
    assert.ok(lifecycleCalls.length > 1, 'the fixture exercises an expensive lifecycle snapshot');
  }
});

test('warm identity lookup failures remove cached content and recover without an unmasked fallback', async () => {
  for (const query of [{}, { id: '6' }]) {
    const calls = [];
    let unavailable = false;
    const handler = loadHandler({ calls, tableRead: async path => {
      if (unavailable && path.startsWith('public_profile_content?')) throw Object.assign(new Error('private diagnostic'), { code: 'QUERY_FAILED' });
    } });
    const read = async () => {
      const res = fakeRes();
      await handler({ query }, res);
      assert.equal(res.statusCode, 200);
      return res.body;
    };
    const original = cardById(await read(), 'v41:84532:6');
    const scope = query.id ? [original] : FIXTURES.v41_artworks;
    assert.equal(original.creator_name, 'soulpainter');
    unavailable = true;
    calls.length = 0;
    const failed = await read(), card = cardById(failed, 'v41:84532:6');
    assert.equal(card.creator_name, null);
    assert.equal('ownership_profiles' in card, false);
    if (query.id) assert.equal(card.creator_avatar_url, null);
    assert.ok(failed.warnings.some(warning => warning.table === 'public_profile_content'));
    assert.doesNotMatch(JSON.stringify(failed), /soulpainter|cdn\.example\/owner|private diagnostic/);
    assertWarmProjectionReads(calls, scope);
    unavailable = false;
    calls.length = 0;
    const recovered = await read();
    assert.equal(cardById(recovered, 'v41:84532:6').creator_name, 'soulpainter');
    assert.equal(recovered.warnings.some(warning => warning.table === 'public_profile_content'), false);
    assertWarmProjectionReads(calls, scope);
  }
});

test('cached direct identities retain pending bidder roles and explicit missing profiles', async () => {
  const fixtures = structuredClone(FIXTURES), calls = [];
  const handler = loadHandler({ fixtures, calls });
  const read = async () => {
    const res = fakeRes();
    await handler({ query: { id: '3' } }, res);
    assert.equal(res.statusCode, 200);
    return cardById(res.body, 'v41:84532:3');
  };
  await read();
  fixtures.public_profile_content = fixtures.public_profile_content.filter(row => row.wallet_address !== PENDING_WINNER.toLowerCase());
  calls.length = 0;
  const card = await read();
  assert.deepEqual(Object.keys(card.ownership_profiles).sort(), [CREATOR, PENDING_WINNER].map(address => address.toLowerCase()).sort());
  assert.equal(card.ownership_profiles[PENDING_WINNER.toLowerCase()], null);
  assert.equal(card.auction_winner_address, null);
  assert.equal(card.current_owner_address, null);
  assertWarmProjectionReads(calls, [card]);
});

test('exact ownership identities include the pending highest bidder without inventing settled roles',async()=>{
  const card=cardById(await projectCards({id:'3'}),'v41:84532:3');
  assert.deepEqual(Object.keys(card.ownership_profiles).sort(),[CREATOR,PENDING_WINNER].map(address=>address.toLowerCase()).sort());
  assert.equal(card.auction_winner_address,null);assert.equal(card.current_owner_address,null);
  assert.equal(card.ownership_profiles[PENDING_WINNER.toLowerCase()].username,'pending bidder');
  const active=cardById(await projectCards({id:'2'}),'v41:84532:2');
  assert.deepEqual(Object.keys(active.ownership_profiles),[CREATOR.toLowerCase()]);
});

test('ownership profile absence is explicit while a failed lookup keeps client fallback available',async()=>{
  const fixtures={...FIXTURES,public_profile_content:FIXTURES.public_profile_content.filter(row=>row.wallet_address!==FIRST_COLLECTOR.toLowerCase())};
  const card=cardById(await projectCards({id:'4'},{fixtures}),'v41:84532:4');
  assert.equal(card.ownership_profiles[FIRST_COLLECTOR.toLowerCase()],null);
  const calls=[];
  const body=await projectCards({id:'4'},{calls,tableRead:async path=>{
    if(path.startsWith('public_profile_content?'))throw Object.assign(new Error('private backend detail'),{code:'QUERY_FAILED'});
  }});
  const failed=cardById(body,'v41:84532:4');
  assert.equal('ownership_profiles' in failed,false);
  assert.equal(failed.auction_winner_address,FIRST_COLLECTOR);
  assert.equal(body.warnings.some(warning=>warning.table==='public_profile_content'&&warning.code==='QUERY_FAILED'),true);
  assert.equal(calls.filter(path=>path.startsWith('public_profile_content?')).length,1);
  assert.doesNotMatch(JSON.stringify(body),/private backend detail/);
});

test('an identity shared by creator, first collector and owner is queried once', async () => {
  const fixtures = structuredClone(FIXTURES);
  fixtures.v41_artworks.find(row => row.chain_id === 84532 && row.artwork_id === '4').creator = FIRST_COLLECTOR.toLowerCase();
  const calls = [];
  const card = cardById(await projectCards({ id: '4' }, { fixtures, calls }), 'v41:84532:4');
  assert.deepEqual(Object.keys(card.ownership_profiles), [FIRST_COLLECTOR.toLowerCase()]);
  const reads = calls.filter(path => path.startsWith('public_profile_content?'));
  assert.equal(reads.length, 1);
  assert.equal(new URLSearchParams(reads[0].split('?')[1]).get('limit'), '1');
});

test('exact ownership identities remain isolated across colliding chain and artwork IDs', async () => {
  for (const [chain, collector] of [[84532, FIRST_COLLECTOR], [11155111, LEGACY_COLLECTOR]]) {
    const calls = [];
    const card = cardById(await projectCards({ id: `v41:${chain}:4` }, { calls }), `v41:${chain}:4`);
    assert.equal(card.auction_winner_address, collector);
    assert.deepEqual(Object.keys(card.ownership_profiles).sort(), [CREATOR, collector].map(address => address.toLowerCase()).sort());
    assert.equal(calls.filter(path => path.startsWith('public_profile_content?')).length, 1);
  }
});

test('ownership identity lookup starts while unrelated metadata, bids and signals remain pending', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const calls = [];
  let complete = false;
  const request = projectCards({ id: '6' }, {
    calls,
    tableRead: async path => {
      if (/^(v41_bids|artwork_social_signals)\?/.test(path)) await pending;
    },
    metadataRead: async () => {
      await pending;
      return { name: 'Fixture Art', image: 'https://img.test/a.png' };
    }
  }).then(body => { complete = true; return body; });
  try {
    await new Promise(setImmediate);
    assert.equal(complete, false);
    assert.equal(calls.filter(path => path.startsWith('public_profile_content?')).length, 1);
  } finally {
    release();
    await request;
  }
});
