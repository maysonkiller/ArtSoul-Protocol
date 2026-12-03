import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import artworks, { readVisibleArtworkCard, readVisibleArtworkCards } from '../src/api/routes/public/artworks.js';
import provenance from '../src/api/routes/public/artwork-provenance.js';
import { receiptIssuer } from '../src/api/ordinary-artwork-receipts.js';

const address = n => `0x${String(n).repeat(40)}`;
const CORE = address('a'), NFT = address('b'), CREATOR = address('1'), FIRST = address('2'), BUYER = address('3'), OWNER = address('4');
const hash = n => `0x${n.toString(16).padStart(64, '0')}`;
const env = { SUPABASE_URL: 'https://cards.example.test', SUPABASE_SERVICE_ROLE_KEY: 'offline-card-fixture',
  ARTSOUL_PLATFORM_PUBLISHER_BASE_SEPOLIA: '', ARTSOUL_AURA_SOURCES_ENABLED:'false',
  ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'false',
  ARTSOUL_NFT_OWNERSHIP_ENABLED: 'true', ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: CORE,
  ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA: NFT, ARTSOUL_NFT_OWNERSHIP_CORE_CODE_HASH: hash(1),
  ARTSOUL_NFT_OWNERSHIP_NFT_CODE_HASH: hash(2) };
const boundary = () => ({ indexed_through: 120, confirmed_through: 115, covered_hash: hash(120), state_revision: '1234' });
const transfer = () => ({ block_number: 110, log_index: 9, transaction_hash: hash(110),
  recorded_at: '2026-11-01T00:00:00+00:00', from_address: BUYER, to_address: OWNER });
const proof = () => ({ artwork_id: '77', token_id: '7', verified: true, first_collector_address: FIRST,
  current_owner_address: OWNER, latest_transfer: transfer(), active_listing: null, ...boundary() });
const lifecycle = () => [
  ['ArtworkRegistered', 10, { artworkId: '77', creator: CREATOR, metadataURI: 'ipfs://fixture' }],
  ['AuctionCreated', 11, { artworkId: '77', auctionId: '9', creator: CREATOR, startPrice: '1000000000000000000', duration: '86400' }],
  ['AuctionEnded', 19, { auctionId: '9', winner: FIRST, winningBid: '2000000000000000000', settlementDeadline: '1793563200' }],
  ['SettlementCompleted', 20, { artworkId: '77', auctionId: '9', tokenId: '7', winner: FIRST, finalPrice: '2000000000000000000' }],
  ['ResaleCompleted', 30, { tokenId: '7', seller: FIRST, buyer: BUYER, price: '3000000000000000000' }]
].map(([event_name, block_number, event_data]) => ({ chain_id: 84532, contract_address: CORE,
  event_name, event_data, block_number, log_index: 5, transaction_hash: hash(block_number), indexed_at: '2026-10-01T00:00:00Z' }));
const fixture = () => ({
  v41_artworks: [{ chain_id: 84532, artwork_id: '77', token_id: '7', creator: CREATOR, minted: true,
    canonical_floor: '2000000000000000000', active_auction_id: '', metadata_uri: 'data:application/json,%7B%22name%22%3A%22Test%22%7D',
    block_number: 10, last_updated_block: 20, transaction_hash: hash(10), indexed_at: '2026-10-01T00:00:00Z' }],
  v41_auctions: [], v41_bids: [], v41_floor_history: [], v41_trust_signals: [], artwork_social_signals: [],
  artwork_moderation_visibility: [], v41_public_metrics: [], v41_auction_endings: [], contract_events: [],
  public_profile_content: [CREATOR, FIRST, BUYER, OWNER].map((wallet_address, i) => ({ wallet_address, username: `artist${i}`, avatar_url: null })),
  v41_settlements: [{ chain_id: 84532, artwork_id: '77', auction_id: '9', token_id: '7', settlement_status: 'completed',
    winner: FIRST, final_price: '2000000000000000000', block_number: 20, log_index: 4, transaction_hash: hash(20) }],
  v41_resale_history: [{ chain_id: 84532, token_id: '7', seller: FIRST, buyer: BUYER,
    price: '3000000000000000000', block_number: 30, log_index: 5, transaction_hash: hash(30) }],
  v41_resale_listings: [{ chain_id: 84532, token_id: '7', seller: BUYER, active: true, price: '4000000000000000000', last_updated_block: 40 }]
});

test('public handlers send nothing before the whole-read retry guard completes', async () => {
  for (const file of ['artworks.js','artwork-provenance.js']) {
    const source = readFileSync(new URL(`../src/api/routes/public/${file}`, import.meta.url), 'utf8');
    let completedInnerRead = false;
    const scope = {
      process: {env: {ARTSOUL_AURA_SOURCES_ENABLED: 'true'}},
      withCatalogMintOrigins: async cards => cards,
      allowMethods: () => true, PUBLIC_CHAIN_IDS: new Set([84532]), CANONICAL_PUBLIC_CHAIN_ID: 84532,
      PROJECTION_CACHE_MS: 30000, parseDirectLookup: () => null, parseCreatorScope: () => null, protocolId: () => '', validateArtworkId: () => null,
      getProjectionSnapshot: async () => ({ cards: [], bids: new Map(), diagnostics: {}, warnings: [], publicMetrics: null, ownership: null }),
      filterCards: cards => cards, recheckNftOwnership: async () => null,
      readWithNftOwnershipRetry: async operation => {
        await operation();
        completedInnerRead = true;
        throw Object.assign(new Error('Configuration changed after the retry completed'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
      },
      sendError: (res, error) => res.status(error.statusCode).json({ error: error.code })
    };
    vm.runInNewContext(source.slice(source.indexOf('export default async function handler'))
      .replace('export default async function handler', 'this.handler = async function handler'), scope);
    const res = response(), sent = [];
    res.json = function(body) { sent.push({ status: this.statusCode, body }); return this; };
    await scope.handler(request(), res);
    assert.equal(completedInnerRead, true, `${file} must reach the outer retry boundary`);
    assert.equal(sent.length, 1, file);
    assert.equal(sent[0].status, 503, file); assert.equal(sent[0].body.error, 'NFT_OWNERSHIP_UNAVAILABLE');
    assert.equal(res.headers['cache-control'], 'private, no-store');
  }
});
const response = () => ({ statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; },
  setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, json(body) { this.body = body; return this; }, end() {} });
const request = (query = {}) => ({ method: 'GET', headers: {}, query });

test('public NFT consumers use one verified history across cards, filters, saved items and timelines', async t => {
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]])), originalFetch = globalThis.fetch;
  let rows, owners, marker, calls, afterRead, history, frameSetting, sourceStates;
  t.beforeEach(() => {
    Object.assign(process.env, env); rows = fixture(); owners = [proof()]; marker = boundary(); calls = []; afterRead = null;
    frameSetting = {enabled: true, revision: 1};
    sourceStates = [];
    history = { transfers: [{ ...transfer(), block_number: 30, log_index: 4, transaction_hash: hash(30), from_address: FIRST, to_address: BUYER }, transfer()], complete: true,
      lifecycle: lifecycle(), lifecycle_available: true, lifecycle_complete: true };
    globalThis.fetch = async (url, options = {}) => {
      const parsed = new URL(url); assert.equal(parsed.origin, env.SUPABASE_URL);
      const name = parsed.pathname.split('/rest/v1/')[1]; calls.push({ name, query: parsed.searchParams, body: options.body && JSON.parse(options.body) });
      const body = calls.at(-1).body;
      let result;
      if (name === 'rpc/read_verified_nft_boundary') result = [{ ...marker }];
      else if (name === 'rpc/read_aura_border_setting') result = [frameSetting];
      else if (name === 'rpc/publisher_frame_states') {
        assert.deepEqual(body,{p_chain:84532,p_scope:CORE,p_addresses:[CREATOR]});
        result = sourceStates;
      }
      else if (name === 'rpc/read_verified_nft_cards') result = body.p_artwork_ids.map(id => ({ ...owners.find(row => row.artwork_id === id), ...marker }));
      else if (name === 'rpc/read_verified_nft_history') result = { ...history, ownership: { ...owners[0], ...marker } };
      else if (name === 'rpc/read_public_search_cards') result = { artworks: rows.v41_artworks, metadata: [{ name: 'Test' }],
        auctions: rows.v41_auctions, settlements: rows.v41_settlements, listings: rows.v41_resale_listings,
        resales: rows.v41_resale_history, signals: [{ like: 0, would_buy: 0, watching: 0 }] };
      else {
        assert.ok(Object.hasOwn(rows, name), `Unexpected fixture request: ${name}`);
        result = rows[name].filter(row => [...parsed.searchParams].every(([key, value]) => {
          if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
          if (value.startsWith('in.(')) return value.slice(4, -1).split(',').includes(String(row[key]));
          return true;
        }));
      }
      const encoded = JSON.stringify(result);
      await afterRead?.(name);
      return new Response(encoded, { headers: { 'Content-Type': 'application/json' } });
    };
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const cardRequest = async query => { const res = response(); await artworks(request(query), res); return res; };
  const issuerQuery = { chain_id: '84532', artwork_id: '77', core_address: CORE, nft_address: NFT };
  const historyRequest = async () => { const res = response(); await provenance(request({ chain_id: '84532', artwork_id: '77' }), res); return res; };
  const assertOwner = card => {
    assert.equal(card.current_owner_address, OWNER); assert.equal(card.auction_winner_address, FIRST);
    assert.equal(card.ownership_status, 'verified'); assert.equal(card.resale_seller, null);
    assert.notEqual(card.status, 'for_sale'); assert.equal(card.sale_price, '0'); assert.equal(card.canonical_floor, '2');
  };

  const designatePlatform = () => {
    process.env.ARTSOUL_AURA_SOURCES_ENABLED='true';
    sourceStates=[{address:CREATOR,kind:'platform',enabled:true,revision:1}];
    rows.v41_artworks[0].log_index = 5;
    const registration = lifecycle()[0];
    registration.artwork_id = '77';
    registration.event_data.metadataURI = rows.v41_artworks[0].metadata_uri;
    rows.contract_events = [registration];
  };
  await t.test('a settled personal work retains its verified Founder origin after a transfer without an official mark', async () => {
    designatePlatform();
    sourceStates = [{address:CREATOR,kind:'founder',enabled:true,revision:2}];
    const card = (await cardRequest({id:'77'})).body.data[0];
    assert.equal(card.aura_kind,'founder');
    assert.equal(card.founder_origin_verified,true);
    assert.equal(card.platform_origin_verified,undefined);
    assert.equal(card.current_owner_address,OWNER);
  });
  await t.test('staff source decisions follow the original publisher across sales and can revoke a configured wallet', async () => {
    designatePlatform();
    process.env.ARTSOUL_AURA_SOURCES_ENABLED='true';
    process.env.ARTSOUL_PLATFORM_PUBLISHER_BASE_SEPOLIA='';
    sourceStates=[{address:CREATOR,kind:'platform',enabled:true,revision:1}];
    const card=(await cardRequest({id:'77'})).body.data[0];
    assert.equal(card.aura_kind,'platform');
    assert.equal(card.current_owner_address,OWNER);
    process.env.ARTSOUL_PLATFORM_PUBLISHER_BASE_SEPOLIA=CORE+':'+CREATOR;
    sourceStates=[{address:CREATOR,kind:'platform',enabled:false,revision:2}];
    assert.equal((await cardRequest({id:'77'})).body.data[0].aura_kind,undefined);
    process.env.ARTSOUL_AURA_SOURCES_ENABLED='false';
    assert.equal((await cardRequest({id:'77'})).body.data[0].aura_kind,undefined);
  });
  await t.test('only the designated, registered and minted work receives the platform frame across public readers', async () => {
    designatePlatform();
    const cards = [(await cardRequest({})).body.data[0], (await cardRequest({id:'77'})).body.data[0],
      await readVisibleArtworkCard(84532, '77'), (await readVisibleArtworkCards(84532, ['77'], CORE))[0]];
    for (const card of cards) {
      assert.equal(card.aura_kind, 'platform');
      assert.equal(card.aura_border_text, true);
    }
    const registrations = calls.filter(call => call.name === 'contract_events');
    assert.equal(registrations.length, 4);
    assert.ok(registrations.every(call => call.query.get('contract_address') === `ilike.${CORE}` &&
      call.query.get('transaction_hash') === `in.(${hash(10)})` && call.query.get('select').split(',').includes('artwork_id::text')));
    const artworkReads = calls.filter(call => call.name === 'v41_artworks' && call.query.get('select').split(',').includes('minted'));
    assert.ok(artworkReads.length >= 2 && artworkReads.every(call => call.query.get('select').split(',').includes('log_index')));
    rows.contract_events = [];
    assert.equal((await cardRequest({})).body.data[0].aura_kind, undefined);
  });
  await t.test('warm catalog and detail reads follow changes to the label while preserving frame eligibility', async () => {
    designatePlatform();
    for (const enabled of [true, false, true]) {
      frameSetting = {enabled, revision: frameSetting.revision + 1};
      for (const query of [{}, {id:'77'}]) {
        const result = await cardRequest(query);
        assert.equal(result.statusCode, 200);
        assert.equal(result.body.data[0].aura_kind, 'platform');
        assert.equal(result.body.data[0].aura_border_text, enabled ? true : undefined);
      }
    }
  });
  await t.test('reader omits the frame when the registration cannot confirm the projected identity', async () => {
    designatePlatform();
    const original = rows.contract_events[0];
    for (const change of [
      {chain_id: 11155111}, {contract_address: BUYER}, {log_index: 7}, {transaction_hash: hash(11)},
      {block_number: 11}, {event_data: {...original.event_data, creator: BUYER}},
      {event_data: {...original.event_data, creator: [CREATOR]}}, {event_data: {...original.event_data, artworkId: ['77']}},
      {event_data: {...original.event_data, artworkId: '78'}}, {event_data: {...original.event_data, metadataURI: 'ipfs://different'}}
    ]) {
      rows.contract_events = [{...original, ...change}];
      const card = (await cardRequest({id:'77'})).body.data[0];
      assert.equal(card.aura_kind, undefined);
      assertOwner(card);
    }
    rows.contract_events = [original, original];
    assert.equal((await cardRequest({id:'77'})).body.data[0].aura_kind, undefined);
  });
  await t.test('historical safe numeric event identifiers match their decimal proof', async () => {
    designatePlatform();
    rows.contract_events[0].event_data.artworkId = 77;
    assert.equal((await cardRequest({id:'77'})).body.data[0].aura_kind, 'platform');
  });
  await t.test('unconfigured or unrelated publishers cannot introduce marks or authority reads using artwork metadata', async () => {
    designatePlatform();
    sourceStates=[];
    const work = rows.v41_artworks[0];
    work.metadata_uri = 'data:application/json,' + encodeURIComponent(JSON.stringify({aura_kind:'platform', genesis:true, verified:true}));
    for (const config of ['', `${NFT}:${CREATOR}`, `${CORE}:${BUYER}`, `${CORE}:${address('0')}`]) {
      process.env.ARTSOUL_PLATFORM_PUBLISHER_BASE_SEPOLIA = config;
      assert.equal((await cardRequest({id:'77'})).body.data[0].aura_kind, undefined);
    }
    assert.equal(calls.filter(call => call.name === 'contract_events').length, 0);
    assert.equal(calls.filter(call => call.name === 'rpc/read_aura_border_setting').length, 0);
  });
  await t.test('registration-read failure preserves the ordinary card and omits its aura', async () => {
    designatePlatform();
    afterRead = name => { if (name === 'contract_events') throw new Error('Fixture transport unavailable'); };
    const res = await cardRequest({ id: '77' });
    assert.equal(res.statusCode, 200);
    assertOwner(res.body.data[0]);
    assert.equal(res.body.data[0].aura_kind, undefined);
  });
  await t.test('unavailable appearance storage keeps a verified frame and leaves its label off', async () => {
    designatePlatform();
    afterRead = name => { if (name === 'rpc/read_aura_border_setting') throw new Error('Setting unavailable'); };
    const res = await cardRequest({id:'77'});
    assert.equal(res.statusCode,200);
    assert.equal(res.body.data[0].aura_kind,'platform');
    assert.equal(res.body.data[0].aura_border_text,undefined);
  });
  await t.test('an unminted work or unconfirmed ownership cannot earn a frame', async () => {
    designatePlatform();
    owners[0].latest_transfer.block_number = 116;
    assert.equal((await cardRequest({ id: '77' })).body.data[0].aura_kind, undefined);
    Object.assign(rows.v41_artworks[0], { minted: false, token_id: null });
    Object.assign(owners[0], { verified: false, token_id: null, first_collector_address: null, current_owner_address: null, latest_transfer: null });
    assert.equal((await cardRequest({ id: '77' })).body.data[0].aura_kind, undefined);
    assert.equal(calls.filter(call => call.name === 'contract_events').length, 0);
  });
  await t.test('a rewind during the registration read cannot return the old platform frame', async () => {
    designatePlatform();
    afterRead = name => { if (name === 'contract_events') marker.state_revision = '1235'; };
    const res = await cardRequest({ id: '77' });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.data, undefined);
  });
  await t.test('one indexed registration read checks twenty qualifying works together', async () => {
    designatePlatform();
    const work = rows.v41_artworks[0], event = rows.contract_events[0];
    rows.v41_artworks = Array.from({length: 21}, (_, i) => ({...work, artwork_id:String(i+1), token_id:String(i+1), transaction_hash:hash(i+1)}));
    owners = rows.v41_artworks.map(row => ({...proof(), artwork_id: row.artwork_id, token_id: row.token_id}));
    rows.contract_events = rows.v41_artworks.map(row => ({...event, artwork_id: row.artwork_id, transaction_hash: row.transaction_hash,
      event_data:{...event.event_data, artworkId:row.artwork_id}}));
    const cards = (await cardRequest({})).body.data;
    assert.equal(cards.length,21);
    assert.ok(cards.every(row=>row.aura_kind==='platform'));
    assert.deepEqual(calls.filter(call=>call.name==='contract_events').map(call=>call.query.get('limit')), ['21','2']);
    rows.contract_events[0].artwork_id = '2';
    const mixed = (await cardRequest({})).body.data;
    assert.equal(mixed.find(row => row.artwork_id === '1').aura_kind, undefined);
    assert.equal(mixed.find(row => row.artwork_id === '2').aura_kind, 'platform');
  });

  for (const size of [1, 20, 200]) await t.test(`a stable ${size}-work feed stays within two ownership proof passes`, async () => {
    rows.v41_artworks = Array.from({ length: size }, (_, i) => ({ ...rows.v41_artworks[0],
      artwork_id: String(i + 1), token_id: String(i + 1) }));
    owners = rows.v41_artworks.map(row => ({ ...proof(), artwork_id: row.artwork_id, token_id: row.token_id }));
    const res = await cardRequest({});
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.count, Math.min(size, 100));
    const batches = calls.filter(call => call.name === 'rpc/read_verified_nft_cards');
    assert.ok(batches.length <= 2 * Math.ceil(size / 20), 'no intermediate full proof before the response guard');
    assert.ok(batches.every(call => call.body.p_artwork_ids.length <= 20));
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 1);
  });

  for (const surface of ['direct', 'feed', 'Saved', 'search']) await t.test(`${surface} rejects a changed owner under an unchanged boundary`, async () => {
    afterRead = name => {
      if (name !== 'rpc/read_verified_nft_cards') return;
      afterRead = null;
      owners[0].current_owner_address = CREATOR;
      owners[0].latest_transfer.to_address = CREATOR;
    };
    if (surface === 'Saved' || surface === 'search') {
      await assert.rejects(surface === 'Saved'
        ? readVisibleArtworkCard(84532, '77')
        : readVisibleArtworkCards(84532, ['77'], CORE), error => error.code === 'NFT_OWNERSHIP_UNAVAILABLE');
    } else {
      const res = await cardRequest(surface === 'direct' ? { id: '77' } : {});
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.error, 'NFT_OWNERSHIP_UNAVAILABLE');
      assert.equal(res.headers['cache-control'], 'private, no-store');
    }
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 1, 'same-boundary mutation cannot retry');
  });

  await t.test('the receipt catalogue coexists with full ownership and follows coverage for the requested issuer', async () => {
    process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED = 'true';
    const scope = { chain_id: 84532, core_address: receiptIssuer.core, nft_address: receiptIssuer.nft };
    const qualified = { ...scope, artwork_id: '77' };
    const timeline = async () => { const res = response(); await provenance(request(qualified), res); return res; };
    const artwork = rows.v41_artworks[0];
    artwork.log_index = 5;
    history.lifecycle[0].event_data.metadataURI = artwork.metadata_uri;
    const work = { ...qualified, creator: CREATOR, block_number: 10, log_index: 5, transaction_hash: hash(10),
      token_id: '7', auction_id: '9', price_wei: '2000000000000000000', first_collector: FIRST,
      sale_hash: hash(20), sale_block: 20, sale_log: 5, mint_log: 4, mint_time: '2026-10-01T00:00:00Z' };
    rows.ordinary_artwork_receipts = [work];
    const list = () => cardRequest({ view: 'registration_receipts' });
    const assertPartial = async () => {
      const card = await cardRequest(qualified), log = await timeline();
      assert.equal(card.statusCode, 200, JSON.stringify(card.body));
      assert.equal(log.statusCode, 200, JSON.stringify(log.body));
      assert.equal(card.body.data[0].source, 'ordinary_artwork_receipts');
      assert.equal(card.body.data[0].current_owner_address, null);
      assert.equal(log.body.complete, false);
      assert.equal(log.body.roles.current_owner_address, null);
      assert.equal((await cardRequest({ ...qualified, owner: FIRST })).statusCode, 503);
    };
    // Both flags on, but the complete reader still belongs to the older pair.
    // Use artwork 1 for the bounded list, which needs no continuation probe.
    const listed = async () => {
      rows.ordinary_artwork_receipts = [{ ...work, artwork_id: '1' }];
      const page = await list();
      assert.equal(page.statusCode, 200, JSON.stringify(page.body));
      assert.equal(page.body.data.length, 1);
      assert.equal(page.body.data[0].core_address, scope.core_address);
      rows.ordinary_artwork_receipts = [work];
    };
    await listed();
    assert.deepEqual((await cardRequest({})).body.receipt_catalog, scope);
    assertOwner((await cardRequest(issuerQuery)).body.data[0]);
    await assertPartial();

    process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA = scope.core_address;
    process.env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA = scope.nft_address;
    history.lifecycle = history.lifecycle.map(event => ({ ...event, contract_address: scope.core_address }));
    await listed();
    assert.deepEqual((await cardRequest({})).body.receipt_catalog, scope);
    marker.confirmed_through = 19;
    await assertPartial();
    marker.confirmed_through = 115;
    for (const result of [await cardRequest(qualified), await timeline()]) assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    assertOwner((await cardRequest(qualified)).body.data[0]);
    assert.equal((await timeline()).body.roles.current_owner_address, OWNER);
    assert.equal((await timeline()).body.complete, true);
    work.transaction_hash = hash(999);
    for (const result of [await cardRequest(qualified), await timeline()]) assert.equal(result.statusCode, 503);
    work.transaction_hash = hash(10);
    const materialized = rows.v41_artworks;
    rows.v41_artworks = [];
    await assertPartial();
    rows.v41_artworks = materialized;
    history.lifecycle = []; history.lifecycle_available = false; history.lifecycle_complete = false;
    await assertPartial();
    // Moderation changes between the initial receipt and the fallback read.
    afterRead = name => { if (name === 'rpc/read_verified_nft_history') rows.ordinary_artwork_receipts = []; };
    for (const handler of [() => cardRequest(qualified), timeline]) {
      rows.ordinary_artwork_receipts = [work];
      assert.equal((await handler()).statusCode, 404);
    }
  });
  await t.test('an issuer-qualified card requires the exact pair and registration even when the work number matches', async () => {
    const artwork = rows.v41_artworks[0];
    artwork.log_index = 5;
    history.lifecycle[0].event_data.metadataURI = artwork.metadata_uri;
    const res = await cardRequest(issuerQuery);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.data[0].core_address, CORE);
    assert.equal(res.body.data[0].nft_address, NFT);
    assert.equal(res.body.data[0].transaction_hash, artwork.transaction_hash);
    assertOwner(res.body.data[0]);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    const earlierCalls = calls.length;
    for (const other of [{ core_address: address('c') }, { nft_address: address('d') }]) {
      const absent = await cardRequest({ ...issuerQuery, ...other });
      assert.equal(absent.statusCode, 404);
      assert.equal(absent.body.data, undefined);
    }
    for (const invalid of [{ core_address: '' }, { nft_address: CORE }, { artwork_id: ['77'] }, { id: '78' }, { chain_id: '11155111' }]) {
      assert.equal((await cardRequest({ ...issuerQuery, ...invalid })).statusCode, 400);
    }
    assert.equal(calls.length, earlierCalls);
    history.lifecycle[0].transaction_hash = hash(11);
    const changed = await cardRequest(issuerQuery);
    assert.equal(changed.statusCode, 503);
    assert.equal(changed.body.data, undefined);
  });
  await t.test('an issuer-qualified unminted work needs its own registration and bypasses a warm legacy cache', async () => {
    const artwork = rows.v41_artworks[0];
    Object.assign(artwork, { minted: false, token_id: null, log_index: 5 });
    rows.v41_settlements = [];
    Object.assign(owners[0], { token_id: null, verified: false, current_owner_address: null, first_collector_address: null, latest_transfer: null });
    history = { transfers: [], complete: false, lifecycle: lifecycle().slice(0, 1), lifecycle_available: true, lifecycle_complete: true };
    history.lifecycle[0].event_data.metadataURI = artwork.metadata_uri;
    const scoped = await cardRequest(issuerQuery);
    assert.equal(scoped.statusCode, 200, JSON.stringify(scoped.body));
    assert.equal(scoped.body.data[0].minted, false);
    assert.equal(scoped.body.data[0].current_owner_address, null);
    history = { ...history, lifecycle: [], lifecycle_available: false, lifecycle_complete: false };
    assert.equal((await cardRequest(issuerQuery)).statusCode, 503);
    process.env.ARTSOUL_NFT_OWNERSHIP_ENABLED = 'false';
    assert.equal((await cardRequest({ id: '77' })).statusCode, 200);
    const offline = await cardRequest(issuerQuery);
    assert.equal(offline.statusCode, 404);
    assert.equal(offline.body.data, undefined);
  });
  await t.test('a hide during issuer verification suppresses the qualified card', async () => {
    const artwork = rows.v41_artworks[0];
    artwork.log_index = 5;
    history.lifecycle[0].event_data.metadataURI = artwork.metadata_uri;
    afterRead = name => {
      if (name === 'rpc/read_verified_nft_history') {
        rows.artwork_moderation_visibility = [{ chain_id: 84532, artwork_id: '77', hidden: true }];
      }
    };
    const res = await cardRequest(issuerQuery);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, []);
    assert.deepEqual(res.body.suppressed_artwork_ids, ['v41:84532:77']);
  });
  await t.test('direct card uses transfer owner, keeps First Collector and suppresses stale listing', async () => {
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200); assertOwner(res.body.data[0]);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.deepEqual(Object.keys(res.body.data[0].ownership_profiles).sort(), [CREATOR, FIRST, OWNER].sort());
    assert.equal(calls[0].name, 'rpc/read_verified_nft_boundary');
    for (const call of calls.filter(call => call.name.startsWith('v41_'))) {
      for (const field of (call.query.get('select') || '').split(',')) {
        assert.ok(!['artwork_id', 'token_id', 'auction_id', 'active_auction_id'].includes(field), `Numeric protocol ID: ${field}`);
      }
    }
  });
  await t.test('owner filter includes recipient and removes former resale buyer', async () => {
    const current = await cardRequest({ owner: OWNER }); assert.equal(current.statusCode, 200); assert.equal(current.body.count, 1);
    assertOwner(current.body.data[0]);
    const former = await cardRequest({ owner: BUYER }); assert.equal(former.body.count, 0);
    assert.equal(former.headers['cache-control'], 'private, no-store');
  });
  await t.test('Saved and search hydration share the exact card ownership rule', async () => {
    assertOwner(await readVisibleArtworkCard(84532, '77'));
    assertOwner((await readVisibleArtworkCards(84532, ['77'], CORE))[0]);
  });
  await t.test('warm direct/feed caches never resurrect an owner after a new transfer', async () => {
    await cardRequest({ id: '77' }); await cardRequest({});
    owners[0].current_owner_address = CREATOR; owners[0].latest_transfer.to_address = CREATOR;
    for (const query of [{ id: '77' }, {}]) {
      const res = await cardRequest(query); assert.equal(res.statusCode, 200); assert.equal(res.body.data[0].current_owner_address, CREATOR);
    }
  });
  await t.test('unknown membership does not fall back to settlement, resale or listing addresses', async () => {
    Object.assign(owners[0], { token_id: null, verified: false, current_owner_address: null, first_collector_address: null, latest_transfer: null });
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0].current_owner_address, null); assert.equal(res.body.data[0].auction_winner_address, null);
    assert.equal(res.body.data[0].resale_seller, null); assert.equal(res.body.data[0].ownership_status, 'unavailable');
    const filtered = await cardRequest({ owner: OWNER }); assert.equal(filtered.statusCode, 503);
    assert.equal(filtered.headers['cache-control'], 'private, no-store');
  });
  await t.test('full feed sample cannot claim to be a complete owner collection', async () => {
    rows.v41_artworks = Array.from({ length: 200 }, (_, i) => ({ ...rows.v41_artworks[0], artwork_id: String(i + 1) }));
    owners = rows.v41_artworks.map(row => ({ ...proof(), artwork_id: row.artwork_id }));
    const res = await cardRequest({ owner: OWNER }); assert.equal(res.statusCode, 503);
  });
  await t.test('profile read overlapping recovery fails without a cached success', async () => {
    afterRead = name => { if (name === 'public_profile_content') marker.state_revision = String(Number(marker.state_revision) + 1); };
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'NFT_OWNERSHIP_UNAVAILABLE'); assert.equal(res.headers['cache-control'], 'private, no-store');
  });
  await t.test('search rechecks ownership after its final visibility query', async () => {
    let visibilityReads = 0;
    afterRead = name => { if (name === 'artwork_moderation_visibility' && ++visibilityReads === 1) marker.state_revision = '1235'; };
    await assert.rejects(readVisibleArtworkCards(84532, ['77'], CORE), error => error.code === 'NFT_OWNERSHIP_UNAVAILABLE');
  });
  await t.test('flag changes during the public projection fail closed', async () => {
    afterRead = name => { if (name === 'public_profile_content') process.env.ARTSOUL_NFT_OWNERSHIP_ENABLED = 'false'; };
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 503);
  });
  await t.test('oversized protocol identifiers remain exact from REST to proof request', async () => {
    const id = String(2n ** 200n), token = String(2n ** 240n);
    Object.assign(rows.v41_artworks[0], { artwork_id: id, token_id: token }); Object.assign(owners[0], { artwork_id: id, token_id: token });
    const res = await cardRequest({ id }); assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0].artwork_id, id); assert.equal(res.body.data[0].token_id, token);
    assert.equal(calls.find(call => call.name === 'rpc/read_verified_nft_cards').body.p_artwork_ids[0], id);
  });
  await t.test('timeline includes a neutral movement and preserves actual separate sale economics', async () => {
    const res = await historyRequest(); assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'private, no-store'); assert.equal(res.body.roles.current_owner_address, OWNER);
    assert.equal(res.body.roles.first_collector_address, FIRST);
    const movement = res.body.events.findLast(event => event.type === 'nft_transferred');
    assert.equal(movement.from_address, BUYER); assert.equal(movement.to_address, OWNER);
    assert.equal(movement.price, undefined); assert.equal(movement.final_price, undefined);
    assert.equal(res.body.events.find(event => event.type === 'resale_completed').price, '3');
    assert.equal(res.body.events.find(event => event.type === 'settlement_completed').final_price, '2');
    assert.equal(res.body.complete, true);
  });
  await t.test('verified sale history retains sub-micro-ETH precision without pricing transfers', async () => {
    history.lifecycle.find(event => event.event_name === 'SettlementCompleted').event_data.finalPrice = '1';
    history.lifecycle.find(event => event.event_name === 'ResaleCompleted').event_data.price = '123456789012';
    const res = await historyRequest();
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.events.find(event => event.type === 'settlement_completed').final_price, '0.000000000000000001');
    assert.equal(res.body.events.find(event => event.type === 'resale_completed').price, '0.000000123456789012');
    for (const movement of res.body.events.filter(event => event.type === 'nft_transferred')) {
      assert.equal(Object.hasOwn(movement, 'price'), false);
      assert.equal(Object.hasOwn(movement, 'final_price'), false);
    }
  });

  await t.test('unverified association prevents token-only timeline reads', async () => {
    Object.assign(owners[0], { token_id: null, verified: false, current_owner_address: null, first_collector_address: null, latest_transfer: null });
    history = { transfers: [], complete: false, lifecycle: [], lifecycle_available: false, lifecycle_complete: false };
    const res = await historyRequest(); assert.equal(res.statusCode, 503);
    assert.equal(calls.some(call => call.name === 'v41_resale_history'), false);
  });
  await t.test('hidden work returns no history without staff access', async () => {
    rows.artwork_moderation_visibility = [{ chain_id: 84532, artwork_id: '77', hidden: true }];
    const res = await historyRequest(); assert.equal(res.statusCode, 404);
    assert.equal(calls.some(call => call.name === 'rpc/read_verified_nft_history'), false);
  });
  await t.test('history rejects a source revision changing during lifecycle reads', async () => {
    afterRead = name => { if (name === 'rpc/read_verified_nft_history') marker.state_revision = '1235'; };
    const res = await historyRequest(); assert.equal(res.statusCode, 503); assert.equal(res.headers['cache-control'], 'private, no-store');
  });
  await t.test('unminted work keeps its lifecycle without inventing a collector or transfer', async () => {
    Object.assign(rows.v41_artworks[0], { minted: false, token_id: null }); rows.v41_settlements = [];
    Object.assign(owners[0], { token_id: null, verified: false, current_owner_address: null, first_collector_address: null, latest_transfer: null });
    history = { transfers: [], complete: false, lifecycle: lifecycle().slice(0, 1), lifecycle_available: true, lifecycle_complete: true };
    const res = await historyRequest(); assert.equal(res.statusCode, 200); assert.equal(res.body.complete, true);
    assert.equal(res.body.roles.current_owner_address, null); assert.deepEqual(res.body.events.map(e => e.type), ['artwork_registered']);
  });
  await t.test('mutable projections newer than the captured boundary cannot mix with old ownership', async () => {
    rows.v41_artworks[0].last_updated_block = 121;
    for (const query of [{ id: '77' }, {}]) {
      const res = await cardRequest(query); assert.equal(res.statusCode, 503);
    }
    await assert.rejects(readVisibleArtworkCards(84532, ['77'], CORE), error => error.code === 'NFT_OWNERSHIP_UNAVAILABLE');
  });
  await t.test('a bounded listing from the verified Core is the only active sale shown', async () => {
    rows.v41_resale_listings[0].seller = OWNER;
    let res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200); assertOwner(res.body.data[0]);
    owners[0].active_listing = { token_id: '7', seller: OWNER, price: '5000000000000000000', last_updated_block: 112 };
    res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0].status, 'for_sale'); assert.equal(res.body.data[0].sale_price, '5');
    assert.equal(res.body.data[0].resale_updated_block, 112);
  });
  await t.test('qualified history never fetches token-only or mutable lifecycle tables', async () => {
    rows.v41_resale_history[0].price = '9000000000000000000';
    rows.v41_resale_history[0].block_number = 121;
    const res = await historyRequest(); assert.equal(res.statusCode, 200);
    assert.equal(res.body.events.find(e => e.type === 'resale_completed').price, '3');
    assert.equal(calls.some(call => ['v41_auctions', 'v41_settlements', 'v41_resale_history', 'v41_resale_listings', 'contract_events'].includes(call.name)), false);
  });
  await t.test('unknown registration cannot invent an unminted timeline', async () => {
    Object.assign(rows.v41_artworks[0], { minted: false, token_id: null });
    Object.assign(owners[0], { token_id: null, verified: false, current_owner_address: null, first_collector_address: null, latest_transfer: null });
    history = { transfers: [], complete: false, lifecycle: [], lifecycle_available: false, lifecycle_complete: false };
    const res = await historyRequest(); assert.equal(res.statusCode, 503);
  });
  await t.test('legacy read-only detail is independent of unavailable Base proof', async () => {
    for (const table of Object.values(rows)) for (const row of table) if (row.chain_id === 84532) row.chain_id = 11155111;
    marker = null;
    const res = await cardRequest({ id: 'v41:11155111:77' }); assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0].chain_id, 11155111);
    assert.equal(calls.some(call => call.name.startsWith('rpc/read_verified_nft_')), false);
  });

  function publishNextBoundary() {
    const height = Number(marker.indexed_through) + 1;
    marker = { indexed_through: height, confirmed_through: height, covered_hash: hash(height),
      state_revision: String(Number(marker.state_revision) + 1) };
    const moved = { ...transfer(), block_number: height, transaction_hash: hash(height),
      from_address: owners[0].current_owner_address, to_address: CREATOR };
    Object.assign(owners[0], { current_owner_address: CREATOR, latest_transfer: moved });
    history.transfers.push(moved);
  }
  const entrypoints = {
    direct: async () => { const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200); return res.body.data[0]; },
    feed: async () => { const res = await cardRequest({ owner: CREATOR }); assert.equal(res.statusCode, 200); assert.equal(res.body.count, 1); return res.body.data[0]; },
    Saved: () => readVisibleArtworkCard(84532, '77'),
    search: async () => (await readVisibleArtworkCards(84532, ['77'], CORE))[0],
    provenance: async () => { const res = await historyRequest(); assert.equal(res.statusCode, 200); return res.body.roles; }
  };
  for (const [name, run] of Object.entries(entrypoints)) await t.test(`${name} restarts its entire read once after a forward publication`, async () => {
    afterRead = request => {
      if (request === 'rpc/read_verified_nft_boundary') { afterRead = null; publishNextBoundary(); }
    };
    assert.equal((await run()).current_owner_address, CREATOR);
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 2);
    const lifecycleRequest = name === 'search' ? 'rpc/read_public_search_cards' : 'v41_artworks';
    assert.equal(calls.filter(call => call.name === lifecycleRequest).length, 2, 'lifecycle inputs must be read again');
  });
  for (const [name, trigger] of [['direct','public_profile_content'], ['search','artwork_moderation_visibility'], ['provenance','rpc/read_verified_nft_history']]) {
    await t.test(`${name} discards hydrated results when its final proof sees a new publication`, async () => {
      afterRead = request => { if (request === trigger) { afterRead = null; publishNextBoundary(); } };
      assert.equal((await entrypoints[name]()).current_owner_address, CREATOR);
      assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 2);
      assert.equal(calls.filter(call => call.name === (name === 'search' ? 'rpc/read_public_search_cards' : 'v41_artworks')).length, 2);
    });
  }
  await t.test('a mutable projection from a valid newer checkpoint restarts before serialization', async () => {
    afterRead = request => {
      if (request === 'rpc/read_verified_nft_boundary') {
        afterRead = null; publishNextBoundary(); rows.v41_artworks[0].last_updated_block = marker.indexed_through;
      }
    };
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 200);
    assert.equal(res.body.data[0].current_owner_address, CREATOR);
    assert.equal(calls.filter(call => call.name === 'v41_artworks').length, 2);
  });
  for (const surface of ['direct','provenance']) await t.test(`${surface} returns unavailable after a second publication instead of nesting retries`, async () => {
    afterRead = request => { if (request === 'rpc/read_verified_nft_boundary') publishNextBoundary(); };
    const res = surface === 'direct' ? await cardRequest({ id: '77' }) : await historyRequest();
    assert.equal(res.statusCode, 503); assert.equal(res.body.error, 'NFT_OWNERSHIP_UNAVAILABLE');
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 2);
    assert.equal(calls.filter(call => call.name === 'v41_artworks').length, 2);
  });
  for (const key of ['ARTSOUL_NFT_OWNERSHIP_ENABLED','ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA']) await t.test(`retry cannot fall back after ${key} changes`, async () => {
    let boundaryReads = 0;
    afterRead = request => {
      if (request !== 'rpc/read_verified_nft_boundary') return;
      if (++boundaryReads === 1) publishNextBoundary();
      else process.env[key] = key.endsWith('ENABLED') ? 'false' : CREATOR;
    };
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'NFT_OWNERSHIP_UNAVAILABLE'); assert.equal(boundaryReads, 2);
    assert.equal(calls.filter(call => call.name === 'v41_artworks').length, 1, 'changed configuration stops before replacement lifecycle reads');
  });
  await t.test('a malformed advanced owner proof is not retried', async () => {
    afterRead = request => {
      if (request === 'rpc/read_verified_nft_boundary') { afterRead = null; publishNextBoundary(); owners[0].token_id = '8'; }
    };
    const res = await cardRequest({ id: '77' }); assert.equal(res.statusCode, 503);
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 1);
  });
  await t.test('a foreign source in advanced history is not retried', async () => {
    afterRead = request => {
      if (request === 'rpc/read_verified_nft_boundary') { afterRead = null; publishNextBoundary(); history.lifecycle[0].contract_address = NFT; }
    };
    const res = await historyRequest(); assert.equal(res.statusCode, 503);
    assert.equal(calls.filter(call => call.name === 'rpc/read_verified_nft_boundary').length, 1);
  });
});
