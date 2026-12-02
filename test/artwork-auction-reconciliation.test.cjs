const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('src/entries/artwork.jsx', 'utf8');
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const CREATOR = `0x${'ab'.repeat(20)}`;
const BIDDER = `0x${'cd'.repeat(20)}`;
const quiet = { log() {}, warn() {}, error() {} };
const plain = value => JSON.parse(JSON.stringify(value));

// Evaluate the actual page functions without JSX or a duplicate state reducer.
// Function declarations end at their matching outer indentation in this file.
function pageFunction(name) {
  const start = new RegExp(`^([ \\t]*)(?:async )?function ${name}\\(`, 'm').exec(source);
  assert.ok(start, `Shipped function ${name} exists`);
  const tail = source.slice(start.index);
  const end = new RegExp(`^${start[1]}}`, 'm').exec(tail);
  assert.ok(end, `Shipped function ${name} has an outer closing brace`);
  return tail.slice(0, end.index + end[0].length);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function projection(overrides = {}) {
  return {
    id: 'v41:84532:28', chain_id: 84532, artwork_id: '28',
    auction_id: '63', active_auction_id: '63', status: 'auction',
    creator: CREATOR, title: 'Current artwork', start_price: '0.001',
    current_bid: '0', highest_bid: '0', current_bidder: null,
    auction_end_time: 1790000000, bids: [], ...overrides
  };
}

const functionNames = [
  'normalizeTimestampMs', 'firstPositiveTimestamp', 'firstDefined', 'parseEthToWei',
  'formatWeiToEth', 'getAuctionHighestBidWei', 'settlementPaymentWei', 'settlementPaymentNotice', 'getAuctionStartingBidWei', 'calculateMinimumBidDetails',
  'projectedAuctionFromArtwork', 'mergeProjectedAuction',
  'bidIdentity', 'advanceBidCursor', 'applyLiveAuctionProjection', 'refreshLiveBidActivity',
  'getAuctionActionId', 'isZeroAddress', 'isSameAddress', 'hasProtocolId', 'hasIssuer', 'loadArtwork', 'startReceiptProjectionRefresh'
];

function page({ getArtwork, getLiveAuctionActivity, getProfile, getArtworkProvenance, hydrateBidderProfiles } = {}) {
  const state = { bidActivity: [], newAuctionPrice: '', resolvedProfileAddresses: new Set(), provenanceState: {} };
  const writes = [];
  const context = vm.createContext({
    console: quiet, ZERO_ADDRESS, WEI_PER_ETH: 10n ** 18n, requestedIssuer: null, issuerView: false,
    artworkId: 'v41:84532:28', isV41CompositeId: true, v41CompositeId: {chainId: 84532, artworkId: '28'},
    artwork: projection(), auction: null,
    artworkLoadSequenceRef: { current: 0 }, liveAuctionIdentityRef: { current: '' }, loadedArtworkIdRef: { current: null },
    artworkSnapshotRef: { current: null }, provenanceSnapshotRef: { current: null },
    bidCursorRef: { current: null }, bidPollInFlightRef: { current: false },
    hydrateBidderProfiles: hydrateBidderProfiles || (async () => {}),
    loadModerationVisibility() {}, readAIValuation: value => value,
    window: { location: { href: 'https://artsoul.example/artwork?id=v41:84532:28' },
      ArtSoulDB: { getArtwork, getLiveAuctionActivity, getProfile, getArtworkProvenance } },
    document: { title: '', getElementById: () => ({ setAttribute() {} }) }
  });
  for (const key of ['artwork', 'auction', 'bidActivity', 'error', 'projectionRetryCount', 'newAuctionPrice',
    'creatorProfile', 'auctionWinnerProfile', 'currentOwnerProfile', 'socialSignals', 'aiGuidance',
    'loading', 'refreshError', 'resolvedProfileAddresses', 'votes', 'userVote', 'interactionState', 'provenanceState']) {
    const setter = `set${key[0].toUpperCase()}${key.slice(1)}`;
    context[setter] = value => {
      state[key] = typeof value === 'function' ? value(state[key]) : value;
      writes.push(key);
      if (key === 'artwork' || key === 'auction') context[key] = state[key];
      if (key === 'artwork') context.artworkSnapshotRef.current = state[key];
      if (key === 'provenanceState') context.provenanceSnapshotRef.current = state[key];
    };
  }
  const minimumBidConstants = ['MIN_ABSOLUTE_BID_INCREMENT_WEI', 'BID_INCREMENT_BPS', 'BPS_DENOMINATOR']
    .map(name => {
      const declaration = source.match(new RegExp(`const ${name} = [^;]+;`))?.[0];
      assert.ok(declaration, `Shipped constant ${name} exists`);
      return declaration;
    });
  vm.runInContext([...minimumBidConstants, ...functionNames.map(pageFunction)].join('\n'), context, { filename: 'shipped-artwork-functions.js' });
  return { page: context, state, writes };
}

function browserDb(fetch) {
  const storage = new Map();
  const window = { localStorage: {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, value)
  }, addEventListener() {}, dispatchEvent() {} };
  vm.runInNewContext(fs.readFileSync('supabase-client.js', 'utf8'), {
    window, document: {}, console: quiet, URL, URLSearchParams, fetch,
    CustomEvent: class { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } }
  });
  return window.ArtSoulDB;
}

function receiptBridge(api, record, resale = false) {
  const db = browserDb();
  if (resale) db.recordConfirmedResale({ chain_id: 84532, artwork_id: '28', token_id: '7',
    seller: CREATOR, active: false, price: '0', transaction_hash: `0x${'12'.repeat(32)}`,
    block_number: 100, transaction_index: 0, ...record });
  else db.recordConfirmedAuction({ chain_id: 84532, artwork_id: '28', auction_id: '63',
    transaction_hash: `0x${'12'.repeat(32)}`, block_number: 100, kind: 'defaulted', patch: {}, ...record });
  api.window.ArtSoulDB.applyConfirmedAuctionUpdate = db.applyConfirmedAuctionUpdate;
  return db;
}

function refreshFromReceipt(api) {
  const listener = source.match(/const refresh = \(\) => \{([\s\S]*?)\n {16}\};/);
  assert.ok(listener, 'the shared receipt listener exists');
  vm.runInContext(listener[1], api);
  // Commit the effect keyed to the updated artwork without waiting for the
  // refresh or profile hydration; React runs it after that state update.
  const effect = source.match(/useEffect\(\(\) => \{\s*if \(!artwork\?\.pending_auction_sync\) return;[\s\S]*?\}, \[artwork\]\);/);
  assert.ok(effect, 'receipt state synchronizes the auction');
  api.useEffect = effect => effect();
  vm.runInContext(effect[0], api);
}

function mountReceiptRefresh(api) {
  const timers = new Map(), listeners = new Map(), visibility = new Set();
  let nextTimer = 0, cleanup;
  api.setTimeout = (callback, delay) => { timers.set(++nextTimer, { callback, delay }); return nextTimer; };
  api.clearTimeout = id => timers.delete(id);
  api.window.addEventListener = (name, listener) => listeners.set(name, listener);
  api.window.removeEventListener = name => listeners.delete(name);
  api.document.visibilityState = 'visible';
  api.document.addEventListener = (_, listener) => visibility.add(listener);
  api.document.removeEventListener = (_, listener) => visibility.delete(listener);
  api.useEffect = effect => { cleanup = effect(); };
  const marker = source.indexOf('let stopReceiptRefresh = () => {};');
  const start = source.lastIndexOf('useEffect(() => {', marker);
  const dependencies = '}, [artworkId, issuerView]);';
  const end = source.indexOf(dependencies, marker) + dependencies.length;
  assert.ok(start >= 0 && end > start, 'mount the shipped receipt listener effect');
  vm.runInContext(source.slice(start, end), api);
  return {
    timers, visibility, cleanup,
    receipt: () => listeners.get('artsoul:resale-confirmed')(),
    auctionReceipt: detail => listeners.get('artsoul:auction-confirmed')({ detail }),
    retry: () => listeners.get('artsoul:receipt-retry')(),
    walletChanged: address => {
      api.window.currentWalletAddress = address;
      listeners.get('artsoul:wallet-state-changed')?.();
    },
    setVisible: visible => {
      api.document.visibilityState = visible ? 'visible' : 'hidden';
      [...visibility].forEach(listener => listener());
    },
    tick: async () => {
      const [id, timer] = timers.entries().next().value || [];
      assert.ok(timer, 'a bounded retry is scheduled');
      timers.delete(id);
      await timer.callback();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
}

async function resalePage(record = {}) {
  const original = projection({ status: 'for_sale', minted: true, token_id: '7',
    current_owner_address: CREATOR, auction_winner_address: CREATOR, canonical_floor: '0.001',
    sale_price: '0.001', resale_seller: CREATOR, resale_updated_block: 20 });
  const feed = { row: original, events: [{ type: 'resale_listed', block_number: 20 }], reads: 0, historyReads: 0 };
  let bridge;
  const fixture = page({
    getArtwork: () => {
      feed.reads++;
      if (feed.error) throw feed.error;
      if (feed.pending) return feed.pending;
      return bridge ? bridge.applyConfirmedAuctionUpdate(feed.row) : feed.row;
    },
    getArtworkProvenance: () => { feed.historyReads++; return { events: [...feed.events], complete: true }; }
  });
  await fixture.page.loadArtwork();
  bridge = receiptBridge(fixture.page, record, true);
  return { ...fixture, feed, clock: mountReceiptRefresh(fixture.page) };
}

async function auctionPage(record = {}) {
  const original = projection({ status: 'settlement_pending', minted: false, token_id: null,
    current_owner_address: null, auction_winner_address: null, canonical_floor: '0' });
  const feed = { row: original, events: [{ type: 'auction_ended', auction_id: '63', block_number: 20 }], reads: 0, historyReads: 0 };
  let bridge;
  const fixture = page({
    getArtwork: () => {
      feed.reads++;
      if (feed.pending) return feed.pending;
      return bridge ? bridge.applyConfirmedAuctionUpdate(feed.row) : feed.row;
    },
    getArtworkProvenance: () => { feed.historyReads++; return { events: [...feed.events], complete: true }; }
  });
  await fixture.page.loadArtwork();
  bridge = receiptBridge(fixture.page, { kind: 'settled', ...record });
  return { ...fixture, feed, bridge, clock: mountReceiptRefresh(fixture.page) };
}

test('a settlement receipt retries delayed indexed mint, roles and independently delayed provenance', async () => {
  const { state, feed, clock } = await auctionPage();
  clock.auctionReceipt();
  assert.equal(state.artwork.status, 'sold');
  assert.equal(state.artwork.minted, false, 'a local receipt cannot invent a mint or owner');
  assert.equal(state.artwork.current_owner_address, null);
  await clock.tick();
  assert.equal(state.artwork.pending_auction_sync, true);
  feed.row = { ...feed.row, status: 'sold', minted: true, token_id: '8', canonical_floor: '0.001',
    current_owner_address: BIDDER, auction_winner_address: BIDDER };
  await clock.tick();
  assert.equal(state.artwork.current_owner_address, BIDDER);
  assert.equal(state.artwork.auction_winner_address, BIDDER);
  assert.equal(state.artwork.pending_auction_sync, undefined);
  assert.equal(clock.timers.size, 1, 'indexed ownership cannot stop the separately delayed history refresh');
  feed.events.push({ type: 'settlement_completed', auction_id: '62', block_number: 100 });
  await clock.tick();
  assert.equal(clock.timers.size, 1, 'settlement history from a different auction is not sufficient');
  feed.events.push({ type: 'settlement_completed', auction_id: '63', block_number: 101 });
  await clock.tick();
  assert.equal(state.provenanceState.events.at(-1).type, 'settlement_completed');
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
  assert.equal(state.refreshError, '');
  clock.cleanup();
});

test('settlement replaces an in-flight end-auction refresh without accepting its late response', async () => {
  const { state, feed, clock, bridge } = await auctionPage({ kind: 'ended', patch: { has_winner: true } });
  feed.row = { ...feed.row, status: 'auction' };
  state.artwork.status = 'auction';
  clock.auctionReceipt();
  const old = deferred();
  feed.pending = old.promise;
  const endingRead = clock.tick();
  await new Promise(resolve => setImmediate(resolve));
  bridge.recordConfirmedAuction({ chain_id: 84532, artwork_id: '28', auction_id: '63',
    transaction_hash: `0x${'34'.repeat(32)}`, block_number: 101, kind: 'settled', patch: {} });
  clock.auctionReceipt();
  assert.equal(state.artwork.status, 'sold');
  feed.pending = null;
  feed.row = { ...feed.row, status: 'sold', minted: true, token_id: '8',
    current_owner_address: BIDDER, auction_winner_address: BIDDER };
  feed.events.push({ type: 'settlement_completed', auction_id: '63', block_number: 101 });
  await clock.tick();
  old.resolve(projection({ status: 'settlement_pending', minted: false, pending_auction_sync: true }));
  await endingRead;
  assert.equal(state.artwork.status, 'sold');
  assert.equal(state.artwork.minted, true);
  assert.equal(state.artwork.current_owner_address, BIDDER);
  assert.equal(state.provenanceState.events.at(-1).type, 'settlement_completed');
  assert.equal(clock.timers.size, 0);
  clock.cleanup();
});

test('auction receipt retries have a finite read budget and leave an explicit manual retry state', async () => {
  const { state, feed, clock } = await auctionPage();
  clock.auctionReceipt();
  for (let attempt = 0; attempt < 7; attempt++) await clock.tick();
  assert.equal(feed.reads, 8);
  assert.equal(feed.historyReads, 8);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
  assert.equal(state.artwork.pending_auction_sync, true);
  assert.match(state.refreshError, /still catching up.*Retry/);
  clock.retry();
  assert.equal(clock.timers.size, 1, 'manual retry can start a new bounded window');
  clock.cleanup();
});

test('manual retry retains the auction target when ownership caught up before delayed history', async () => {
  const { state, feed, clock } = await auctionPage();
  clock.auctionReceipt();
  feed.row = { ...feed.row, status: 'sold', minted: true, token_id: '8',
    current_owner_address: BIDDER, auction_winner_address: BIDDER };
  for (let attempt = 0; attempt < 7; attempt++) await clock.tick();
  assert.equal(state.artwork.pending_auction_sync, undefined);
  assert.match(state.refreshError, /still catching up/);
  clock.retry();
  await clock.tick();
  assert.equal(clock.timers.size, 1, 'history-only retry continues after an unchanged history read');
  feed.events.push({ type: 'settlement_completed', auction_id: '63', block_number: 100 });
  await clock.tick();
  assert.equal(state.provenanceState.events.at(-1).type, 'settlement_completed');
  assert.equal(clock.timers.size, 0);
  assert.equal(state.refreshError, '');
  clock.cleanup();
});

test('manual retry preserves the resale target after the listing catches up before history', async () => {
  const { state, feed, clock } = await resalePage();
  clock.receipt();
  feed.row = { ...feed.row, status: 'sold', sale_price: '0', current_owner_address: BIDDER, resale_updated_block: 100 };
  for (let attempt = 0; attempt < 7; attempt++) await clock.tick();
  assert.equal(state.artwork.pending_resale_sync, undefined);
  assert.match(state.refreshError, /still catching up/);
  clock.retry();
  await clock.tick();
  assert.equal(clock.timers.size, 1, 'retry keeps the resale block boundary, not an auction event target');
  feed.events.push({ type: 'resale_completed', block_number: 100 });
  await clock.tick();
  assert.equal(clock.timers.size, 0);
  assert.equal(state.refreshError, '');
  clock.cleanup();
});

test('duplicate receipt events preserve history-only retries and their exhausted warning', async () => {
  for (const auction of [true, false]) {
    const { state, feed, clock } = await (auction ? auctionPage() : resalePage());
    const receipt = auction ? clock.auctionReceipt : clock.receipt;
    receipt();
    feed.row = { ...feed.row, status: 'sold', minted: true, token_id: auction ? '8' : '7',
      current_owner_address: BIDDER, auction_winner_address: BIDDER, resale_updated_block: 100 };
    await clock.tick();
    const pendingTimer = [...clock.timers.keys()][0];
    receipt();
    assert.deepEqual([...clock.timers.keys()], [pendingTimer], 'a duplicate cannot cancel or restart the bounded window');
    for (let attempt = 1; attempt < 7; attempt++) await clock.tick();
    const warning = state.refreshError;
    const reads = feed.reads;
    receipt();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(warning, /still catching up/);
    assert.equal(state.refreshError, warning, 'a detail-less event cannot hide unfinished history');
    assert.equal(feed.reads, reads);
    assert.equal(clock.timers.size, 0);
    clock.cleanup();
  }
});

test('auction receipt retries pause when hidden and artwork cleanup rejects late responses', async () => {
  const { state, writes, feed, clock } = await auctionPage();
  clock.setVisible(false);
  clock.auctionReceipt();
  assert.equal(clock.timers.size, 0);
  assert.equal(feed.reads, 1);
  clock.setVisible(true);
  const delayed = deferred();
  feed.pending = delayed.promise;
  const read = clock.tick();
  const writesBeforeCleanup = writes.length;
  clock.cleanup();
  delayed.resolve({ ...feed.row, status: 'sold', minted: true, token_id: '8', current_owner_address: BIDDER });
  await read;
  assert.equal(writes.length, writesBeforeCleanup);
  assert.equal(state.artwork.current_owner_address, null);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
});

test('account changes cancel only the active receipt read and leave no background retry', async () => {
  const { state, writes, feed, clock } = await auctionPage();
  clock.auctionReceipt();
  const delayed = deferred();
  feed.pending = delayed.promise;
  const read = clock.tick();
  const writesBeforeChange = writes.length;
  clock.walletChanged(CREATOR);
  delayed.resolve({ ...feed.row, status: 'sold', minted: true, token_id: '8', current_owner_address: BIDDER });
  await read;
  assert.equal(writes.length, writesBeforeChange);
  assert.equal(state.artwork.current_owner_address, null);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
  clock.cleanup();
});

test('a receipt for another artwork cannot interrupt pending settlement reconciliation', async () => {
  const { clock, state } = await auctionPage();
  clock.auctionReceipt();
  const timer = [...clock.timers.keys()][0];
  clock.auctionReceipt({ chain_id: 84532, artwork_id: '29' });
  assert.deepEqual([...clock.timers.keys()], [timer]);
  assert.equal(state.artwork.pending_auction_sync, true);
  clock.cleanup();
});

test('a resale receipt refreshes indexed ownership and separately delayed history without restoring Buy', async () => {
  const { state, feed, clock } = await resalePage();
  clock.receipt();
  assert.equal(state.artwork.status, 'sold');
  assert.equal(state.artwork.sale_price, '0');
  assert.equal(state.artwork.current_owner_address, CREATOR, 'the receipt cannot infer ownership');
  await clock.tick();
  assert.equal(state.artwork.pending_resale_sync, true);
  feed.row = { ...feed.row, status: 'sold', sale_price: '0', current_owner_address: BIDDER, resale_updated_block: 100 };
  await clock.tick();
  assert.equal(state.artwork.current_owner_address, BIDDER);
  assert.equal(state.artwork.pending_resale_sync, undefined);
  assert.equal(state.provenanceState.events.length, 1);
  assert.equal(clock.timers.size, 1, 'history still needs to catch up after ownership does');
  feed.events.push({ type: 'resale_completed', block_number: 100, transaction_hash: `0x${'12'.repeat(32)}` });
  await clock.tick();
  assert.equal(state.artwork.status, 'sold');
  assert.equal(state.artwork.auction_winner_address, CREATOR);
  assert.equal(state.artwork.canonical_floor, '0.001');
  assert.equal(state.provenanceState.events.length, 2);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
  assert.equal(feed.reads, 4);
  assert.equal(feed.historyReads, 4);
  clock.cleanup();
});

test('a temporary resale refresh failure preserves the receipt and recovers on a later indexed read', async () => {
  const { state, feed, clock } = await resalePage();
  feed.error = Object.assign(new Error('Offline'), { code: 'ARTWORK_READ_UNAVAILABLE' });
  clock.receipt();
  await clock.tick();
  assert.equal(state.artwork.status, 'sold');
  assert.equal(state.artwork.current_owner_address, CREATOR);
  assert.match(state.refreshError, /could not be refreshed/);
  feed.error = null;
  feed.row = { ...feed.row, status: 'sold', sale_price: '0', current_owner_address: BIDDER, resale_updated_block: 100 };
  feed.events.push({ type: 'resale_completed', block_number: 100 });
  await clock.tick();
  assert.equal(state.artwork.current_owner_address, BIDDER);
  assert.equal(state.refreshError, '');
  assert.equal(clock.timers.size, 0);
  clock.cleanup();
});

test('resale reconciliation has a finite read budget even when the projection never catches up', async () => {
  const { state, feed, clock } = await resalePage();
  clock.receipt();
  for (let attempt = 0; attempt < 7; attempt++) await clock.tick();
  assert.equal(feed.reads, 8, 'one initial page read and seven bounded receipt reads');
  assert.equal(feed.historyReads, 8);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
  assert.equal(state.artwork.current_owner_address, CREATOR);
  assert.equal(state.artwork.status, 'sold');
  clock.cleanup();
});

test('resale refresh pauses while hidden and cleanup prevents late reads from changing the page', async () => {
  const { state, writes, feed, clock } = await resalePage();
  clock.setVisible(false);
  clock.receipt();
  assert.equal(clock.timers.size, 0);
  assert.equal(feed.reads, 1);
  clock.setVisible(true);
  await clock.tick();
  clock.setVisible(false);
  await clock.tick();
  assert.equal(feed.reads, 2, 'a scheduled timer cannot fetch after the page becomes hidden');
  clock.setVisible(true);
  const delayed = deferred();
  feed.pending = delayed.promise;
  const read = clock.tick();
  const writesBeforeCleanup = writes.length;
  clock.cleanup();
  delayed.resolve({ ...feed.row, status: 'sold', current_owner_address: BIDDER, resale_updated_block: 100 });
  await read;
  assert.equal(writes.length, writesBeforeCleanup, 'unmounted or changed artwork rejects the late response');
  assert.equal(state.artwork.current_owner_address, CREATOR);
  assert.equal(clock.timers.size, 0);
  assert.equal(clock.visibility.size, 0);
});

test('unrelated or already-indexed resale receipts do not start a reconciliation loop', async () => {
  for (const record of [{ artwork_id: '29' }, { token_id: '8' }, { chain_id: 11155111 },
    { seller: BIDDER }, { block_number: 20 }]) {
    const { state, clock } = await resalePage(record);
    clock.receipt();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(clock.timers.size, 0);
    assert.equal(state.artwork.status, 'for_sale');
    assert.equal(state.artwork.current_owner_address, CREATOR);
    clock.cleanup();
  }
});

for (const { kind, originalStatus, expectedState, patch } of [
  { kind: 'defaulted', originalStatus: 'settlement_pending', expectedState: 'DEFAULTED', patch: {} },
  { kind: 'ended', originalStatus: 'auction', expectedState: 'ENDED_NO_BIDS', patch: { has_winner: false } },
  { kind: 'ended', originalStatus: 'auction', expectedState: 'WAITING_PAYMENT',
    patch: { has_winner: true, settlement_deadline: Math.floor(Date.now() / 1000) + 86400 } }
]) {
  test(`a confirmed ${expectedState} retires the previous action while refresh stalls or fails`, async () => {
    const refresh = deferred(), stalePoll = deferred(), profiles = deferred();
    let refreshing = false, hydratingPoll = false, profileReads = 0;
    const original = projection({ status: originalStatus, settlement_deadline: 1790000000,
      current_owner_address: CREATOR, canonical_floor: '0', minted: false });
    const { page: api, state } = page({
      getArtwork: () => refreshing ? refresh.promise : original,
      getLiveAuctionActivity: () => stalePoll.promise,
      hydrateBidderProfiles: () => { profileReads++; return hydratingPoll ? profiles.promise : Promise.resolve(); }
    });
    await api.loadArtwork();
    hydratingPoll = true;
    const poll = api.refreshLiveBidActivity();
    stalePoll.resolve({ auction: original, bids: [{ bidder: BIDDER, block_number: 99, log_index: 0 }] });
    await new Promise(resolve => setImmediate(resolve));
    const readsBeforeReceipt = profileReads;
    receiptBridge(api, { kind, patch });
    refreshing = true;
    refreshFromReceipt(api);
    assert.equal(state.auction.state, expectedState);
    assert.equal(state.auction.ended, true);
    assert.equal(state.artwork.current_owner_address, CREATOR);
    assert.equal(state.artwork.canonical_floor, '0');
    assert.equal(state.artwork.minted, false);
    assert.equal(profileReads, readsBeforeReceipt, 'receipt synchronization does not repeat profile hydration');
    if (kind === 'defaulted') {
      const waiting = source.match(/const awaitingPayment = ([^;]+);/)[1];
      api.mintedArtwork = state.artwork.minted;
      assert.equal(vm.runInContext(waiting, api), false, 'Close Expired Settlement is no longer offered');
    } else {
      vm.runInContext([pageFunction('normalizeAuctionTimestamp'), pageFunction('isAuctionEndActionAvailable')].join('\n'), api);
      api.getAuctionHelper = () => null;
      assert.equal(api.isAuctionEndActionAvailable(state.auction), false, 'End Expired Auction is no longer offered');
    }
    profiles.resolve();
    await poll;
    assert.equal(state.auction.state, expectedState, 'an earlier live poll cannot restore the previous action');
    refresh.reject(Object.assign(new Error('Offline'), { code: 'ARTWORK_READ_UNAVAILABLE' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.auction.state, expectedState);
    assert.match(state.refreshError, /could not be refreshed/);
  });
}

test('unrelated or older auction receipts cannot close the displayed round', async () => {
  for (const record of [{ artwork_id: '29' }, { chain_id: 11155111 }, { auction_id: '62' }]) {
    const refresh = deferred();
    let refreshing = false;
    const original = projection({ status: 'settlement_pending', settlement_deadline: 1790000000 });
    const { page: api, state } = page({ getArtwork: () => refreshing ? refresh.promise : original });
    await api.loadArtwork();
    const auction = state.auction;
    receiptBridge(api, record);
    refreshing = true;
    refreshFromReceipt(api);
    assert.equal(state.artwork, original);
    assert.equal(state.auction, auction);
    assert.equal(state.auction.state, 'WAITING_PAYMENT');
    refresh.reject(Object.assign(new Error('Offline'), { code: 'ARTWORK_READ_UNAVAILABLE' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.auction, auction);
  }
});

test('artwork replaces all auction-round fields when artwork 28 advances from auction 35 to 63', () => {
  const { page: api } = page();
  const old = api.projectedAuctionFromArtwork(projection({ auction_id: '35', start_price: '1',
    current_bid: '2', highest_bid: '2', current_bidder: BIDDER, auction_end_time: 1780000000 }));
  old.depositAmount = '0.2';
  const current = api.mergeProjectedAuction(old, projection());
  assert.equal(current.auctionId, '63');
  assert.equal(current.artworkId, '28');
  assert.equal(current.chainId, 84532);
  assert.equal(current.startPrice, '0.001');
  assert.equal(current.startingPrice, '0.001');
  assert.equal(current.currentBid, '0');
  assert.equal(current.highestBid, '0');
  assert.equal(current.highestBidder, ZERO_ADDRESS);
  assert.equal(current.current_bidder, ZERO_ADDRESS);
  assert.equal(current.endTime, 1790000000);
  assert.equal(current.depositAmount, undefined);
  assert.equal(current.status, 'active');
});

test('winner payment copy uses the actual locked deposit and retains exact wei', () => {
  const { page: api } = page();
  const bid = '0.020000000000000001';
  const live = { ...api.projectedAuctionFromArtwork(projection({status: 'settlement_pending',
    highest_bid: bid, current_bid: bid, current_bidder: BIDDER})), settlementPending: true };
  for (const [depositLocked, remaining] of [
    ['0', bid], ['0.02', '0.000000000000000001'], [bid, '0'], ['0.03', '0']
  ]) {
    assert.equal(api.settlementPaymentNotice({...live, depositLocked}),
      `Payment due after deposit: ${remaining} test ETH. Gas is separate.`);
  }
  const locked = {...live, depositLocked: '0.02'};
  const pending = projection({status: 'settlement_pending', highest_bid: bid, current_bid: bid, current_bidder: BIDDER});
  assert.equal(api.settlementPaymentNotice(api.mergeProjectedAuction(locked, pending)), api.settlementPaymentNotice(locked));
  for (const unavailable of [
    api.projectedAuctionFromArtwork(pending), {...live, depositLocked: null}, {...live, depositLocked: 'bad'},
    {...live, depositAmount: '0'}, {...locked, settlementPending: false},
    api.mergeProjectedAuction(locked, {...pending, highest_bid: '0.03', current_bid: '0.03'}),
    api.mergeProjectedAuction(locked, {...pending, current_bidder: CREATOR}),
    api.mergeProjectedAuction(locked, {...pending, auction_id: '64'})
  ]) {
    assert.match(api.settlementPaymentNotice(unavailable), /Deposit details are unavailable/);
  }
  assert.match(source, /\{settlementPaymentNotice\(auction\)\}<\/p>/);
  assert.doesNotMatch(source, /Complete Settlement & Mint NFT -/);
});

test('artwork ignores an older auction even if its final bid is larger', () => {
  const { page: api } = page();
  const current = api.projectedAuctionFromArtwork(projection());
  const result = api.mergeProjectedAuction(current, projection({ auction_id: '35', current_bid: '50', highest_bid: '50' }));
  assert.equal(result, current);
});

test('a stale active projection cannot reopen any terminal state of the same auction', () => {
  const { page: api } = page();
  for (const status of ['ended_no_bids', 'settlement_pending', 'defaulted', 'sold']) {
    const terminal = api.projectedAuctionFromArtwork(projection({ status }));
    assert.equal(api.mergeProjectedAuction(terminal, projection()), terminal, status);
  }
});

test('bid monotonicity is retained within one round but not shared between chains or artworks', () => {
  const { page: api } = page();
  const current = api.projectedAuctionFromArtwork(projection({ current_bid: '0.2', highest_bid: '0.2', current_bidder: BIDDER }));
  assert.equal(api.mergeProjectedAuction(current, projection()).highestBid, '0.2');
  for (const identity of [{ chain_id: 11155111 }, { artwork_id: '29' }]) {
    const result = api.mergeProjectedAuction(current, projection(identity));
    assert.equal(result.highestBid, '0');
    assert.equal(result.highestBidder, ZERO_ADDRESS);
  }
});

test('live first-bid polling advances the displayed minimum and prefill beyond the initial RPC quote', async () => {
  const initial = projection({ artwork_id: '14', auction_id: '75', active_auction_id: '75' });
  let live = {
    bids: [{ bidder: BIDDER, bid_amount: '0.001', block_number: 56674116, log_index: 1 }],
    auction: { ...initial, current_bid: '0.001', highest_bid: '0.001', current_bidder: BIDDER }
  };
  const { page: api, state } = page({ getLiveAuctionActivity: async () => live });
  await api.applyLiveAuctionProjection(initial);
  api.setAuction(current => ({ ...current, minimumBid: '0.001', requiredNextBid: '0.001', minimum_bid: '0.001' }));
  assert.equal(api.calculateMinimumBidDetails(state.auction).eth, '0.001');

  await api.refreshLiveBidActivity();
  assert.equal(state.auction.highestBid, '0.001');
  assert.equal(state.bidActivity.length, 1);
  assert.equal(api.calculateMinimumBidDetails(state.auction).wei, 11000000000000000n);
  assert.equal(api.calculateMinimumBidDetails(state.auction).eth, '0.011');

  let bidAmount = '0.001';
  api.setBidAmount = update => { bidAmount = update(bidAmount); };
  api.isAuctionClosedForBidding = () => false;
  api.useEffect = effect => effect();
  const prefillEffect = source.match(/useEffect\(\(\) => \{\s*if \(!auction \|\| isAuctionClosedForBidding\(auction\)\) return;\s*const minimumBidDetails = calculateMinimumBidDetails\(auction\);[\s\S]*?\}, \[auction\]\);/);
  assert.ok(prefillEffect, 'the shipped auction-change effect updates the bid prefill');
  vm.runInContext(prefillEffect[0], api);
  assert.equal(bidAmount, '0.011');
  bidAmount = '0.02';
  vm.runInContext(prefillEffect[0], api);
  assert.equal(bidAmount, '0.02', 'a valid higher user amount is retained');

  live = { bids: [], auction: initial };
  await api.refreshLiveBidActivity();
  assert.equal(state.auction.highestBid, '0.001', 'an older indexer response cannot lower the bid');
  assert.equal(api.calculateMinimumBidDetails(state.auction).eth, '0.011');
});

test('old reads cannot shorten a confirmed extension and a fresh canonical correction can replace it', () => {
  const { page: api } = page();
  const old = projection({ auction_end_time: 2000000000, auction_original_end_time: 2000000000, auction_updated_block: 100 });
  const extended = { ...old, auction_end_time: 2000000600, auction_updated_block: 103 };
  const current = api.mergeProjectedAuction(api.projectedAuctionFromArtwork(old), extended, true);
  assert.equal(api.mergeProjectedAuction(current, old), current, 'older cached row');
  const receipt = { ...current, deadlineReceiptUntil: Date.now() + 60000 };
  assert.equal(api.mergeProjectedAuction(receipt, old, true), receipt, 'indexer has yet to reach the receipt block');
  assert.equal(api.mergeProjectedAuction(receipt, { ...old, auction_updated_block: 103 }, true), receipt, 'earlier event in the same block');
  assert.equal(api.mergeProjectedAuction(receipt, { ...old, status: 'settlement_pending', pending_auction_sync: true }).ended, true,
    'a later confirmed close applied to an older artwork snapshot still retires bidding');
  assert.equal(api.mergeProjectedAuction(current, old, true).endTime, old.auction_end_time, 'canonical rollback');
  const next = api.mergeProjectedAuction(current, { ...old, auction_id: '64' });
  assert.equal(next.endTime, old.auction_end_time);
  assert.equal(next.originalEndTime, old.auction_original_end_time);
});

test('minimum quotes remain valid for unchanged bids and reset with newer bids or auction rounds', () => {
  const { page: api } = page();
  const current = {
    ...api.projectedAuctionFromArtwork(projection({ current_bid: '0.4', highest_bid: '0.4' })),
    minimumBid: '0.410000000000000002', requiredNextBid: '0.410000000000000002'
  };
  for (const highestBid of ['0.4', '0.1']) {
    const unchanged = api.mergeProjectedAuction(current, projection({ current_bid: highestBid, highest_bid: highestBid }));
    assert.equal(api.calculateMinimumBidDetails(unchanged).eth, '0.410000000000000002',
      'keep a contract quote ahead of an unchanged or lagging projection');
  }
  const quoteAhead = { ...current, minimumBid: '0.512500000000000002', requiredNextBid: '0.512500000000000002' };
  const partlyCaughtUp = api.mergeProjectedAuction(quoteAhead,
    projection({ current_bid: '0.400000000000000001', highest_bid: '0.400000000000000001' }));
  assert.equal(api.calculateMinimumBidDetails(partlyCaughtUp).eth, '0.512500000000000002',
    'a partial indexer catch-up cannot lower a newer contract quote');
  const advanced = api.mergeProjectedAuction(current,
    projection({ current_bid: '1.000000000000000001', highest_bid: '1.000000000000000001' }));
  assert.equal(api.calculateMinimumBidDetails(advanced).eth, '1.025000000000000002',
    'the new bid uses the exact contract ceiling rule');
  const nextRound = api.mergeProjectedAuction(advanced, projection({ auction_id: '64', start_price: '0.002' }));
  assert.equal(api.calculateMinimumBidDetails(nextRound).eth, '0.002', 'a new round does not inherit the previous minimum');
});

test('two artwork loads finishing in reverse order retain the latest artwork, auction, and page title', async () => {
  const first = deferred();
  const second = deferred();
  let calls = 0;
  const { page: api, state } = page({ getArtwork: () => ++calls === 1 ? first.promise : second.promise });
  const oldLoad = api.loadArtwork();
  const newLoad = api.loadArtwork();
  second.resolve(projection({ title: 'Latest round' }));
  assert.equal(await newLoad, true);
  first.resolve(projection({ auction_id: '35', title: 'Stale round' }));
  assert.equal(await oldLoad, false);
  assert.equal(state.artwork.auction_id, '63');
  assert.equal(state.auction.auctionId, '63');
  assert.equal(state.error, null);
  assert.equal(state.loading, false);
  assert.equal(api.document.title, 'Latest round - ArtSoul');
});

test('provenance starts alongside the artwork but cannot reveal a failed or still-pending artwork', async () => {
  for (const fail of [false, true]) {
    const artwork = deferred(), history = deferred(); let reads = 0;
    const {page: api, state} = page({getArtwork: () => artwork.promise,
      getArtworkProvenance: ({chain_id, artwork_id}) => {
        assert.equal(chain_id, 84532); assert.equal(artwork_id, '28'); reads++; return history.promise;
      }});
    const work = api.loadArtwork();
    await new Promise(resolve => setImmediate(resolve));
    const startedWhileArtworkPending = reads;
    history.resolve({events: [{kind:'indexed'}], complete:true});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.provenanceState.status, undefined, 'history is not revealed before the canonical artwork');
    if (fail) artwork.reject(new Error('Artwork unavailable')); else artwork.resolve(projection());
    await work;
    assert.equal(startedWhileArtworkPending, 1, 'independent history request must not wait for artwork metadata');
    assert.equal(reads, 1, 'the parallel response is reused');
    assert.equal(state.provenanceState.status, fail ? undefined : 'ready');
  }
});

test('a failed parallel provenance read does not fail the primary artwork', async () => {
  const {page: api, state} = page({getArtwork: async () => projection(),
    getArtworkProvenance: async () => {throw new Error('History temporarily unavailable');}});
  assert.equal(await api.loadArtwork(), true);
  assert.equal(state.loading, false);
  assert.equal(state.provenanceState.status, 'unavailable');
});

test('artwork 1 shows only its issuing pair’s sale while the legacy work keeps its own sale', async () => {
  const signed = require('../docs/testnet/ordinary-auction-1-settlement.json');
  const { readRecordedNftSale } = await import('../src/features/artwork/nft-sale-record.js');
  const work = {chain_id: signed.chainId, artwork_id: '1'};
  const pair = {core_address: signed.coreAddress, nft_address: signed.nftAddress};
  const config = {window: {}};
  vm.runInNewContext(fs.readFileSync('contracts-config.js', 'utf8'), config);
  const prototype = config.window.ARTSOUL_CONTRACTS.baseSepolia;
  const legacyPair = {core_address: prototype.core.toLowerCase(), nft_address: prototype.nft.toLowerCase()};
  const token = signed.mintBlockEvidence.tokenId;
  const sale = {type: 'settlement_completed', auction_id: signed.auctionId, token_id: token,
    transaction_hash: signed.transactionHash, block_number: signed.blockNumber, log_index: 10,
    first_collector_address: signed.mintBlockEvidence.firstCollector, final_price: '0.001'};
  const replacement = {success: true, ...work, ...pair, complete: true, events: [sale]};
  const legacy = {success: true, ...work, complete: true, events: [{...sale, block_number: 100, transaction_hash: '0x' + '12'.repeat(32),
    first_collector_address: BIDDER, final_price: '1.000000000000000001'}]};
  const {page: api, state} = page();
  api.v41CompositeId = {chainId: work.chain_id, artworkId: work.artwork_id};
  api.artworkId = 'v41:84532:1';
  const card = projection({...work, id: api.artworkId, status: 'sold', minted: true, token_id: token,
    auction_id: signed.auctionId, active_auction_id: '', ownership_profiles: {[CREATOR]: null}});
  let detail = card, scopedHistory = replacement;
  const lookups = [];
  api.window.ArtSoulDB = browserDb(async (path, options) => {
    assert.equal(options.method, 'GET');
    const url = new URL(path, 'https://fixture.invalid');
    if (url.pathname === '/api/public/artworks') return Response.json({data: [detail]});
    assert.equal(url.pathname, '/api/public/artwork-provenance');
    const query = Object.fromEntries(url.searchParams);
    lookups.push(query);
    if (query.core_address === legacyPair.core_address && query.nft_address === legacyPair.nft_address) {
      return Response.json({...legacy, ...legacyPair});
    }
    return Response.json(query.core_address === pair.core_address && query.nft_address === pair.nft_address
      ? await scopedHistory : legacy);
  });
  const lastSale = () => readRecordedNftSale(state.provenanceState, token);
  assert.equal(await api.loadArtwork(), true);
  assert.equal(lastSale().amount, legacy.events[0].final_price);
  assert.deepEqual(lookups, [{chain_id: '84532', artwork_id: '1'}]);

  const pending = deferred();
  scopedHistory = pending.promise;
  detail = {...card, ...pair};
  const refresh = api.loadArtwork();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(state.provenanceState.events), [], 'the legacy sale disappears while the new issuer is loading');
  pending.resolve(replacement);
  assert.equal(await refresh, true);
  assert.deepEqual(lookups.at(-1), {chain_id: '84532', artwork_id: '1', ...pair});
  assert.deepEqual(plain(lastSale().event), sale);
  assert.equal(lastSale().amount, '0.001');

  const beforeMisses = lookups.length;
  const mismatches = [legacy, {...legacy, ...legacyPair}, {...replacement, core_address: legacyPair.core_address},
    {...replacement, nft_address: legacyPair.nft_address}, {...replacement, chain_id: 11155111},
    {...replacement, artwork_id: '2'}, {...replacement, complete: undefined}];
  for (const response of mismatches) {
    scopedHistory = response;
    assert.equal(await api.loadArtwork(), true);
    assert.equal(state.provenanceState.status, 'unavailable');
    assert.equal(lastSale(), null);
  }
  assert.deepEqual(lookups.slice(beforeMisses), mismatches.map(() => ({chain_id: '84532', artwork_id: '1', ...pair})));
  for (const invalid of [{core_address: pair.core_address}, {nft_address: pair.nft_address}, {...pair, artwork_id: 2 ** 53}]) {
    assert.equal(await api.window.ArtSoulDB.getArtworkProvenance({...work, ...invalid}), null);
  }
  assert.equal(lookups.length, beforeMisses + mismatches.length);
  detail = {...card, ...legacyPair};
  await api.loadArtwork();
  assert.deepEqual(plain(lastSale().event), legacy.events[0]);
  detail = card;
  await api.loadArtwork();
  assert.equal(lastSale().amount, legacy.events[0].final_price);
});

test('an obsolete failed artwork read cannot replace a newer successful page with an error', async () => {
  const first = deferred();
  let calls = 0;
  const { page: api, state } = page({ getArtwork: () => ++calls === 1 ? first.promise : Promise.resolve(projection()) });
  const oldLoad = api.loadArtwork();
  assert.equal(await api.loadArtwork(), true);
  first.reject(new Error('Old request failed'));
  assert.equal(await oldLoad, false);
  assert.equal(state.error, null);
  assert.equal(state.artwork.auction_id, '63');
});

test('late profile and provenance hydration from an older load cannot overwrite the new load', async () => {
  const oldProfile = deferred();
  const oldProvenance = deferred();
  const profileRequested = deferred();
  let profileCalls = 0;
  let provenanceCalls = 0;
  const { page: api, state } = page({
    getArtwork: async () => projection({ creator_id: CREATOR }),
    getProfile: () => {
      profileRequested.resolve();
      return ++profileCalls === 1 ? oldProfile.promise : Promise.resolve({ username: 'Current identity' });
    },
    getArtworkProvenance: () => ++provenanceCalls === 1 ? oldProvenance.promise : Promise.resolve({ events: [{ kind: 'current' }], complete: true })
  });
  const oldLoad = api.loadArtwork();
  // Wait until the first load has entered its independent enrichment requests.
  await Promise.race([profileRequested.promise, oldLoad.then(() => assert.fail('The profile request was not issued'))]);
  assert.equal(profileCalls, 1);
  assert.equal(await api.loadArtwork(), true);
  oldProfile.resolve({ username: 'Stale identity' });
  oldProvenance.resolve({ events: [{ kind: 'stale' }], complete: true });
  await oldLoad;
  assert.equal(state.creatorProfile.username, 'Current identity');
  assert.deepEqual(plain(state.provenanceState.events), [{ kind: 'current' }]);
});

test('a same-artwork refresh retains the hydrated creator while the next profile read is pending', async () => {
  const pending = deferred(); let reads = 0;
  const profile = {wallet_address: CREATOR, username: 'Artist', avatar_url: '/artist.png'};
  const {page: api, state} = page({getArtwork: async () => projection({creator_id: CREATOR}),
    getProfile: async () => ++reads === 1 ? profile : pending.promise});
  await api.loadArtwork();
  assert.equal(state.creatorProfile, profile);
  const refresh = api.loadArtwork(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.creatorProfile, profile, 'a sparse projection does not replace the resolved avatar');
  pending.resolve(profile); await refresh;
});

test('exact role identities seed before content and confirmed missing profiles do not trigger another lookup', async () => {
  const OWNER = `0x${'ef'.repeat(20)}`;
  const identities = {
    [CREATOR]: {wallet_address: CREATOR, username: 'Artist', avatar_url: '/artist.png'},
    [BIDDER]: {wallet_address: BIDDER, username: 'Collector', avatar_url: '/collector.png'},
    [OWNER]: null
  };
  let reads = 0;
  const {page: api, state, writes} = page({
    getArtwork: async () => projection({creator_id: CREATOR, auction_winner_address: BIDDER,
      current_owner_address: OWNER, ownership_profiles: identities}),
    getProfile: async () => {reads++; throw new Error('Covered identity must not be requested again');}
  });
  await api.loadArtwork();
  assert.equal(reads, 0);
  assert.equal(state.creatorProfile.username, 'Artist');
  assert.equal(state.auctionWinnerProfile.username, 'Collector');
  assert.equal(state.currentOwnerProfile.wallet_address, OWNER);
  assert.equal(state.currentOwnerProfile.username, '');
  for (const setter of ['creatorProfile', 'auctionWinnerProfile', 'currentOwnerProfile', 'resolvedProfileAddresses']) {
    assert(writes.indexOf(setter) < writes.indexOf('loading'), setter + ' is committed before content');
  }
  assert.deepEqual([...state.resolvedProfileAddresses].sort(), Object.keys(identities).sort());
});

test('an uncovered role profile resolves independently while another profile remains slow', async () => {
  const slow = deferred(), started = deferred();
  const {page: api, state} = page({
    getArtwork: async () => projection({creator_id: CREATOR, auction_winner_address: BIDDER}),
    getProfile: address => address === CREATOR ? slow.promise : (started.resolve(), Promise.resolve({wallet_address: BIDDER, username: 'Collector'}))
  });
  const work = api.loadArtwork();
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.auctionWinnerProfile.username, 'Collector');
  assert.equal(state.resolvedProfileAddresses.has(BIDDER), true);
  assert.equal(state.resolvedProfileAddresses.has(CREATOR), false);
  slow.resolve({wallet_address: CREATOR, username: 'Artist'});
  await work;
  assert.equal(state.creatorProfile.username, 'Artist');
});

test('bid history reuses exact role profiles, including confirmed absence', async () => {
  let reads = 0, rendered;
  const hydrate = vm.runInNewContext(`(${pageFunction('hydrateBidderProfiles')})`, {
    bidderProfileCacheRef: {current: new Map()}, console: quiet,
    window: {ArtSoulDB: {getProfile: async () => {reads++;}}},
    setBidderProfiles: update => {rendered = update({});}
  });
  await hydrate([{bidder: BIDDER}, {bidder: CREATOR}], {
    [BIDDER]: {wallet_address: BIDDER, username: 'Collector'}, [CREATOR]: null
  });
  assert.equal(reads, 0);
  assert.equal(rendered[BIDDER].username, 'Collector');
  assert.equal(rendered[CREATOR], null);
});

test('incremental polling drains 250 ordered unread bids with no duplicate or skipped log coordinates', async () => {
  const seed = {bidder: BIDDER, block_number: 1, log_index: 0, transaction_hash: 'seed'};
  const events = Array.from({length: 250}, (_, i) => ({bidder: BIDDER,
    block_number: 2 + Math.floor(i / 2), log_index: i % 2, transaction_hash: 'bid-' + i,
    bid_amount: '1.000000000000000001'}));
  const requests = [];
  const {page: api, state} = page({getLiveAuctionActivity: async options => {
    requests.push([options.after_block, options.after_log]);
    const remaining = events.filter(b => b.block_number > options.after_block ||
      (b.block_number === options.after_block && b.log_index > options.after_log));
    const rows = remaining.slice(0, 100).reverse();
    return {bids: rows, has_more: rows.length === 100,
      auction: projection({current_bid: '1.000000000000000001', highest_bid: '1.000000000000000001', current_bidder: BIDDER})};
  }});
  await api.applyLiveAuctionProjection(projection({bids: [seed]}));
  await api.refreshLiveBidActivity();
  assert.deepEqual(requests, [[1,0],[51,1],[101,1]]);
  assert.deepEqual(plain(state.bidActivity.map(b => b.transaction_hash)), [...events].reverse().map(b => b.transaction_hash).concat('seed'));
  assert.equal(state.auction.highestBid, '1.000000000000000001');
  assert.deepEqual(plain(api.bidCursorRef.current), {block:126, log:1});
  await api.refreshLiveBidActivity();
  assert.equal(state.bidActivity.length, 251);
});

test('incremental catch-up retains progress on failure, bounds each poll and labels the retained history', async () => {
  const seed = {bidder: BIDDER, block_number: 1, log_index: 0, transaction_hash: 'seed'};
  const events = Array.from({length: 650}, (_, i) => ({bidder: BIDDER,
    block_number: i + 2, log_index: 0, transaction_hash: 'bid-' + i}));
  let requests = 0, fail = true;
  const {page: api, state} = page({getLiveAuctionActivity: async options => {
    requests++;
    if (fail && requests === 2) throw Error('fixture outage');
    const rows = events.filter(b => b.block_number > options.after_block).slice(0, 100).reverse();
    return {bids: rows, has_more: rows.length === 100};
  }});
  await api.applyLiveAuctionProjection(projection({bids:[seed]}));
  await api.refreshLiveBidActivity();
  assert.equal(state.bidActivity.length,101);
  assert.equal(api.bidCursorRef.current.block,101);
  assert.equal(api.bidPollInFlightRef.current,false);
  fail=false;
  await api.refreshLiveBidActivity();
  assert.equal(requests,6,'at most four pages per poll');
  assert.equal(api.bidCursorRef.current.block,501);
  assert.equal(state.bidActivity.length,500);
  await api.refreshLiveBidActivity();
  assert.equal(api.bidCursorRef.current.block,651);
  assert.deepEqual(plain(state.bidActivity.map(b => b.block_number)), Array.from({length:500},(_,i)=>651-i));
  assert.match(source, /bidActivity\.length.*'bids'} shown/);
});

test('navigation during the second catch-up page discards the stale response', async () => {
  const later = deferred();
  let calls = 0;
  const {page: api, state} = page({getLiveAuctionActivity: async () => {
    calls++;
    if (calls === 1) return {bids:[{bidder:BIDDER,block_number:2,log_index:0,transaction_hash:'first'}],has_more:true};
    return later.promise;
  }});
  await api.applyLiveAuctionProjection(projection({bids:[{bidder:BIDDER,block_number:1,log_index:0,transaction_hash:'seed'}]}));
  const polling = api.refreshLiveBidActivity();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2, 'the second request is pending');
  api.artworkLoadSequenceRef.current++;
  later.resolve({bids:[{bidder:BIDDER,block_number:3,log_index:0,transaction_hash:'late'}],has_more:false});
  await polling;
  assert.equal(state.bidActivity.length,2);
  assert.equal(api.bidCursorRef.current.block,2);
  assert.equal(api.bidPollInFlightRef.current,false);
});

test('a new auction resets its bid cursor and ignores a late live response from the previous auction', async () => {
  const delayed = deferred();
  const requests = [];
  const { page: api, state } = page({ getLiveAuctionActivity: options => { requests.push(options); return delayed.promise; } });
  await api.applyLiveAuctionProjection(projection({ auction_id: '35', bids: [{ bidder: BIDDER, block_number: 12, log_index: 1 }] }));
  const poll = api.refreshLiveBidActivity();
  assert.equal(requests[0].auction_id, '35');
  assert.equal(requests[0].after_block, 12);
  await api.applyLiveAuctionProjection(projection());
  assert.equal(api.bidCursorRef.current, null);
  delayed.resolve({ bids: [{ bidder: BIDDER, block_number: 13, log_index: 1 }], auction: projection({ auction_id: '35', current_bid: '100' }) });
  await poll;
  assert.equal(state.auction.auctionId, '63');
  assert.equal(state.auction.currentBid, '0');
  assert.equal(state.bidActivity.length, 0);
  assert.equal(api.bidCursorRef.current, null);
  assert.equal(api.bidPollInFlightRef.current, false);
});

test('starting another artwork load invalidates an in-flight poll even before the auction identity changes', async () => {
  const delayed = deferred();
  const { page: api, state } = page({ getLiveAuctionActivity: () => delayed.promise });
  await api.applyLiveAuctionProjection(projection());
  const poll = api.refreshLiveBidActivity();
  api.artworkLoadSequenceRef.current += 1;
  delayed.resolve({ bids: [{ bidder: BIDDER, block_number: 10, log_index: 0 }], auction: projection({ current_bid: '99' }) });
  await poll;
  assert.equal(state.bidActivity.length, 0);
  assert.equal(state.auction.currentBid, '0');
  assert.equal(api.bidPollInFlightRef.current, false);
});

test('a temporary refresh outage retains a loaded terminal page and retry clears the warning', async () => {
  let fail = false;
  const { page: api, state } = page({ getArtwork: async () => {
    if (fail) throw Object.assign(new Error('Offline'), { code: 'ARTWORK_READ_UNAVAILABLE' });
    return projection({ status: 'ended_no_bids', pending_auction_sync: true });
  } });
  await api.loadArtwork();
  const loaded = state.artwork;
  fail = true;
  assert.equal(await api.loadArtwork(), false);
  assert.equal(state.artwork, loaded);
  assert.equal(state.auction.ended, true);
  assert.equal(state.error, null);
  assert.match(state.refreshError, /could not be refreshed/);
  fail = false;
  await api.loadArtwork();
  assert.equal(state.refreshError, '');
});

test('initial read failures and a successful unavailable projection never pretend to be a retained page', async () => {
  let unavailable = Object.assign(new Error('Offline'), { code: 'ARTWORK_READ_UNAVAILABLE' });
  const { page: api, state } = page({ getArtwork: async () => {
    if (unavailable) throw unavailable;
    return projection();
  } });
  await api.loadArtwork();
  assert.equal(state.error, 'Offline');
  unavailable = null;
  await api.loadArtwork();
  unavailable = Object.assign(new Error('No visible projection'), { code: 'V41_ARTWORK_NOT_INDEXED' });
  await api.loadArtwork();
  assert.equal(state.error.code, 'V41_ARTWORK_NOT_INDEXED');
  assert.equal(state.refreshError, '');
});

test('a suppressed artwork exits the pending loader and renders neutral unavailable actions', async () => {
  let available = true;
  const { page: api, state } = page({ getArtwork: async () => {
    if (available) return projection();
    throw Object.assign(new Error('This artwork is currently unavailable.'), { code: 'ARTWORK_UNAVAILABLE' });
  } });
  await api.loadArtwork();
  assert(state.artwork && state.auction, 'start with an already visible auction');
  available = false;
  assert.equal(await api.loadArtwork(), false);
  assert.equal(state.loading, false);
  assert.equal(state.error.code, 'ARTWORK_UNAVAILABLE');
  assert.equal(state.artwork, null);
  assert.equal(state.auction, null, 'hidden artwork stops the live auction poll');
  assert.equal(api.loadedArtworkIdRef.current, null);

  const retryGuard = source.indexOf("if (error?.code !== 'V41_ARTWORK_NOT_INDEXED'");
  const retryStart = source.lastIndexOf('useEffect(() => {', retryGuard);
  const retryEnd = source.indexOf('}, [artworkId, error?.code, isV41CompositeId, projectionRetryCount]);', retryStart);
  assert(retryStart >= 0 && retryEnd > retryStart);
  const timers = [];
  vm.runInNewContext(source.slice(retryStart, retryEnd + '}, [artworkId, error?.code, isV41CompositeId, projectionRetryCount]);'.length), {
    useEffect: effect => effect(), error: state.error, artworkId: api.artworkId, isV41CompositeId: true,
    projectionRetryCount: 0, PROJECTION_RETRY_DELAYS_MS: [400], setTimeout: (...args) => timers.push(args),
    document: { visibilityState: 'visible' }
  });
  assert.equal(timers.length, 0, 'unavailable artwork schedules no indexer retry');

  const start = source.indexOf("            if (loading || error?.code === 'V41_ARTWORK_NOT_INDEXED') {");
  const end = source.indexOf('            if (!artwork) {', start);
  const { transformWithOxc } = await import('vite');
  const compiled = await transformWithOxc(`function view() {${source.slice(start, end)}}`, 'unavailable-view.jsx', { jsx: { runtime: 'classic' } });
  const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
  const context = vm.createContext({ React, loading: state.loading, error: state.error });
  vm.runInContext(compiled.code, context);
  const markup = renderToStaticMarkup(React.createElement(context.view));
  assert.match(markup, /Artwork unavailable/);
  assert.match(markup, /This artwork is currently unavailable\./);
  assert.match(markup, /href="\/gallery"/);
  assert.match(markup, /Retry/);
  assert.doesNotMatch(markup, /Loading artwork|indexer|projection|hidden|moderation|aria-busy/);
  available = true;
  assert.equal(await api.loadArtwork(), true);
  assert.equal(state.error, null);
  assert.equal(state.artwork.id, 'v41:84532:28');
});
