// B-03: the public status endpoint reported a dead indexer as healthy.
//
// `lag_to_observed_block` measures the projection against its own newest row.
// When the indexer stops writing, nothing new arrives, nothing is behind
// anything, and the number reads 0. Verified on production 2026-09-14: the
// Ethereum Sepolia chain, stopped since 19 June, reported
// `status: "stopped", lag: 0, stale_projection: false`.
//
// A public beta needs one number that goes wrong when the indexer goes wrong.
import assert from 'node:assert/strict';
import test from 'node:test';

import handler, {
  LIVENESS,
  describeLiveness,
  buildChainStatus
} from '../src/api/routes/public/indexer-status.js';

const NOW = Date.parse('2026-09-14T16:00:00Z');
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();

const verdict = (state) => describeLiveness(state, NOW).liveness;

test('a live indexer reads healthy', () => {
  // The poll interval is 15 seconds and this response is edge-cached for 60,
  // so a healthy reading has to tolerate both.
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(15) }), 'healthy');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(90) }), 'healthy');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(LIVENESS.HEALTHY_MAX_SECONDS) }), 'healthy');
});

test('an indexer that stopped writing does not read healthy', () => {
  // The whole point of the row. Before this, every one of these was healthy.
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(LIVENESS.HEALTHY_MAX_SECONDS + 1) }), 'degraded');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(LIVENESS.DEGRADED_MAX_SECONDS) }), 'degraded');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(LIVENESS.DEGRADED_MAX_SECONDS + 1) }), 'stalled');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(86400) }), 'stalled');
});

test('a chain stopped on purpose is not an incident', () => {
  // Ethereum Sepolia is read-only legacy under canon 13 and its indexer is
  // meant to be off. Paging somebody about it every day would teach them to
  // ignore the signal.
  assert.equal(verdict({ chain_id: 11155111, status: 'stopped', last_indexed_at: ago(7569304) }), 'stopped_by_design');
  assert.equal(verdict({ chain_id: '11155111', status: 'stopped', last_indexed_at: ago(10) }), 'stopped_by_design');
});

test('a fresh shutdown on the operational chain raises an incident and an unconfirmed state fails closed', () => {
  const state = { chain_id: 84532, last_indexed_at: ago(1) };
  assert.equal(verdict({ ...state, status: 'stopped' }), 'stalled');
  for (const status of ['initialized', 'error', '', null]) assert.equal(verdict({ ...state, status }), 'unknown');
});

test('a missing timestamp is unknown rather than healthy', () => {
  // Fail closed: an answer nobody can compute must not look like a good one.
  for (const state of [{ status: 'running' }, { status: 'running', last_indexed_at: 'not a date' }, {}]) {
    assert.equal(verdict(state), 'unknown', JSON.stringify(state));
  }
});

test('the thresholds travel with the answer', () => {
  // So a reader is not comparing against a number they had to find in the
  // source, and so the runbook and the code cannot drift apart.
  const detail = describeLiveness({ status: 'running', last_indexed_at: ago(30) }, NOW);
  assert.equal(detail.seconds_since_last_indexed, 30);
  assert.equal(detail.healthy_within_seconds, LIVENESS.HEALTHY_MAX_SECONDS);
  assert.equal(detail.degraded_within_seconds, LIVENESS.DEGRADED_MAX_SECONDS);
  assert.equal(detail.response_max_age_seconds, 60);
});

test('a clock skew that puts the timestamp ahead does not read as stale', () => {
  const detail = describeLiveness({ status: 'running', last_indexed_at: ago(-30) }, NOW);
  assert.equal(detail.seconds_since_last_indexed, 0);
  assert.equal(detail.liveness, 'healthy');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(-31) }), 'unknown');
  assert.equal(verdict({ status: 'running', last_indexed_at: ago(-86400) }), 'unknown');
});

test('the status route restricts shared cache freshness to its advertised monitoring window', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('[]'));
  const headers = new Map();
  let payload;
  const res = { setHeader: (key, value) => headers.set(key, value), status: () => res, json: value => { payload = value; } };
  await handler({ method: 'GET' }, res);
  assert.equal(headers.get('Cache-Control'), `public, max-age=0, s-maxage=${payload.chains[0].response_max_age_seconds}, must-revalidate`);
});

const CORE = '0x' + 'ab'.repeat(20);
const OTHER = '0x' + 'cd'.repeat(20);
const scope = { chain_id: '84532', core_address: CORE };

function scopedRequest(t, read) {
  for (const [key, value] of Object.entries({ SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-fixture' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const query = new URL(url);
    reads.push({ table: query.pathname.split('/').pop(), params: query.searchParams, signal: options.signal });
    return Response.json(await read(reads.at(-1)));
  });
  return async query => {
    const res = {
      headers: {}, setHeader(key, value) { this.headers[key] = value; },
      status(code) { this.code = code; return this; }, json(value) { this.body = value; }
    };
    await handler({ method: 'GET', query }, res);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    return { ...res, reads };
  };
}

const checkpoint = {
  chain_id: '84532', contract_address: CORE, status: 'running', last_indexed_block: '101',
  last_confirmed_block: '98', confirmation_depth: 3
};
const recordedEvent = {
  chain_id: 84532, contract_address: CORE, block_number: '96', log_index: 0,
  transaction_hash: '0x' + '12'.repeat(32), event_name: 'ArtworkRegistered'
};

test('ordinary status opts in for the reviewed pair, redacts the private record and rejects stale or incomplete coverage', async t => {
  const { receiptIssuer: issuer } = await import('../src/api/ordinary-artwork-receipts.js');
  const previous = process.env.ARTSOUL_ORDINARY_STATUS_ENABLED;
  t.after(() => { if (previous === undefined) delete process.env.ARTSOUL_ORDINARY_STATUS_ENABLED; else process.env.ARTSOUL_ORDINARY_STATUS_ENABLED = previous; });
  const params = { chain_id: '84532', core_address: issuer.core };
  const good = { chain_id: 84532, core_address: issuer.core, nft_address: issuer.nft, observed_at: new Date().toISOString(),
    through_block: '99', through_hash: '0x' + '12'.repeat(32), registration_through_block: '99', nft_through_block: '99',
    event_name: 'ArtworkRegistered', block_number: '96', log_index: 0, transaction_hash: '0x' + '31'.repeat(32), private_field: 'hidden' };
  let rows = [good];
  const request = scopedRequest(t, ({ table, params: filters }) => {
    if (table === 'indexer_state') return [];
    assert.equal(table, 'ordinary_worker_checkpoint');
    assert.equal(filters.get('nft_address'), 'eq.' + issuer.nft);
    return rows;
  });
  delete process.env.ARTSOUL_ORDINARY_STATUS_ENABLED;
  assert.equal((await request(params)).code, 404);
  process.env.ARTSOUL_ORDINARY_STATUS_ENABLED = 'true';
  const result = await request(params);
  assert.equal(result.code, 200);
  assert.ok(!JSON.stringify(result.body).includes('hidden'));
  assert.equal(result.body.indexer.finality, 'finalized');
  assert.equal(result.body.indexer.nft_through_block, 99);
  assert.equal(result.body.latest_core_event.transaction_hash, good.transaction_hash);
  for (const change of [{ core_address: OTHER }, { nft_address: OTHER }, { registration_through_block: '98' }, { through_hash: null },
    { block_number: '100' }, { observed_at: new Date(Date.now() - 130000).toISOString() }, { observed_at: new Date(Date.now() + 60000).toISOString() }]) {
    rows = [{ ...good, ...change }];
    assert.equal((await request(params)).code, 503);
  }
  for (rows of [[], [good,good]]) assert.equal((await request(params)).code, 503);
});

test('issuer status reads only the selected Core heartbeat and its confirmed, source-tagged logs', async t => {
  let events = [recordedEvent];
  const request = scopedRequest(t, ({ table }) => table === 'indexer_state'
    ? [{ ...checkpoint, last_indexed_at: new Date().toISOString() }] : events);
  const { code, body, reads } = await request({ ...scope, core_address: '0x' + 'Ab'.repeat(20) });
  assert.equal(code, 200);
  assert.equal(body.source, 'issuer_indexer_status');
  assert.deepEqual(body.scope, { chain_id: 84532, core_address: CORE });
  assert.equal(body.indexer.liveness, 'healthy');
  assert.equal(body.indexer.response_max_age_seconds, 0);
  assert.equal(body.latest_core_event.log_index, 0);
  assert.equal(body.latest_core_event.transaction_hash, recordedEvent.transaction_hash);
  assert.deepEqual(reads.map(row => row.table), ['indexer_state', 'contract_events']);
  assert.ok(reads[0].signal instanceof AbortSignal);
  assert.equal(reads[0].signal, reads[1].signal);
  for (const read of reads) assert.equal(read.params.get('chain_id'), 'eq.84532');
  assert.equal(reads[1].params.get('contract_address'), 'eq.' + CORE);
  assert.equal(reads[1].params.get('block_number'), 'lte.98');
  assert.equal(reads[1].params.get('order'), 'block_number.desc,log_index.desc');
  events = [];
  assert.equal((await request(scope)).body.latest_core_event, null);
});

test('an incomplete issuer request, mismatched Core or ambiguous checkpoint cannot inherit chain health', async t => {
  let states = [];
  const request = scopedRequest(t, () => states);
  for (const params of [{ chain_id: '84532' }, { ...scope, core_address: [CORE] }, { ...scope, chain_id: '8453' },
    { ...scope, core_address: '0x' + '0'.repeat(40) }, { ...scope, nft_address: OTHER }]) {
    const result = await request(params);
    assert.equal(result.code, 400);
    assert.equal(result.reads.length, 0);
  }
  assert.equal((await request(scope)).code, 404);
  states = [{ ...checkpoint, contract_address: OTHER }];
  assert.equal((await request(scope)).body.error, 'ISSUER_NOT_INDEXED');
  states = [checkpoint, { ...checkpoint, contract_address: OTHER }];
  assert.equal((await request(scope)).code, 503);
  states = [{ ...checkpoint, last_confirmed_block: '102' }];
  const result = await request(scope);
  assert.equal(result.code, 503);
  assert.ok(result.reads.every(({ table }) => table === 'indexer_state'));
});

test('issuer status preserves stalled heartbeats and fails closed on bad or unavailable event evidence', async t => {
  let events = [];
  const request = scopedRequest(t, ({ table }) => {
    if (table === 'indexer_state') return [{ ...checkpoint, last_indexed_at: new Date(Date.now() - 3_600_000).toISOString() }];
    if (events === null) throw new Error('unavailable');
    return events;
  });
  assert.equal((await request(scope)).body.indexer.liveness, 'stalled');
  for (events of [[{ ...recordedEvent, contract_address: OTHER }], [{ ...recordedEvent, block_number: 99 }],
    [{ ...recordedEvent, chain_id: 11155111 }], [{ ...recordedEvent, transaction_hash: '' }], null]) {
    assert.equal((await request(scope)).code, 503);
  }
});

test('the chain rows carry the verdict beside the numbers that hid the problem', () => {
  const chains = buildChainStatus(
    [
      { chain_id: 84532, status: 'running', last_indexed_block: 100, last_confirmed_block: 100, last_indexed_at: ago(20) },
      { chain_id: 11155111, status: 'stopped', last_indexed_block: 5, last_confirmed_block: 5, last_indexed_at: ago(7569304) }
    ],
    { contract_events: [], v41_artworks: [], v41_auctions: [], v41_bids: [], v41_settlements: [], v41_resale_listings: [] },
    NOW
  );

  const base = chains.find((chain) => chain.chain_id === 84532);
  const legacy = chains.find((chain) => chain.chain_id === 11155111);

  assert.equal(base.liveness, 'healthy');
  assert.equal(legacy.liveness, 'stopped_by_design');
  // The old numbers still read 0 for both, which is why the verdict had to be
  // added rather than the numbers reinterpreted.
  assert.equal(base.lag_to_observed_block, 0);
  assert.equal(legacy.lag_to_observed_block, 0);
  assert.equal(legacy.stale_projection, false);
});

test('a stalled indexer is distinguishable from one that is merely behind', () => {
  // Two different incidents with two different responses: a stalled process is
  // restarted, a lagging one is usually an RPC problem.
  const behind = buildChainStatus(
    [{ chain_id: 84532, status: 'running', last_indexed_block: 100, last_confirmed_block: 100, last_indexed_at: ago(20) }],
    {
      contract_events: [{ chain_id: 84532, block_number: 180 }],
      v41_artworks: [], v41_auctions: [], v41_bids: [], v41_settlements: [], v41_resale_listings: []
    },
    NOW
  ).find((chain) => chain.chain_id === 84532);

  assert.equal(behind.liveness, 'healthy', 'it is running');
  assert.equal(behind.stale_projection, true, 'and it is behind its own rows');
  assert.equal(behind.lag_to_observed_block, 80);
});

test('the runbook and the endpoint name the same verdicts', async () => {
  // The runbook tells somebody what to do for each value. A verdict the code
  // can produce and the runbook does not mention is an incident with no
  // instructions; one the runbook mentions and the code cannot produce is a
  // step nobody will ever take.
  const fs = await import('node:fs');
  const path = await import('node:path');
  const url = await import('node:url');

  const root = path.dirname(url.fileURLToPath(import.meta.url));
  const runbook = fs.readFileSync(path.join(root, '..', 'docs', 'runbooks', 'B3_INCIDENT_RESPONSE.md'), 'utf8');

  const produced = new Set([
    describeLiveness({ status: 'running', last_indexed_at: ago(10) }, NOW).liveness,
    describeLiveness({ status: 'running', last_indexed_at: ago(300) }, NOW).liveness,
    describeLiveness({ status: 'running', last_indexed_at: ago(99999) }, NOW).liveness,
    describeLiveness({ chain_id: 11155111, status: 'stopped', last_indexed_at: ago(10) }, NOW).liveness,
    describeLiveness({ status: 'running' }, NOW).liveness
  ]);

  assert.deepEqual(
    [...produced].sort(),
    ['degraded', 'healthy', 'stalled', 'stopped_by_design', 'unknown'],
    'these are the five answers the endpoint can give'
  );

  for (const verdictName of produced) {
    assert.ok(runbook.includes(`\`${verdictName}\``), `the runbook must say what to do about ${verdictName}`);
  }

  // And it must warn against the number that hid the problem.
  assert.match(runbook, /Do not read `lag_to_observed_block` as a health signal/);
});
