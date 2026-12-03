import { allowMethods, normalizeWallet, sendError, supabaseRest } from '../../backend.js';
import { parseHealthCount } from '../../../indexer/health-policy.js';
import { receiptIssuer } from '../../ordinary-artwork-receipts.js';

const PUBLIC_CHAIN_IDS = [84532, 11155111];
const CHAIN_FILTER = `in.(${PUBLIC_CHAIN_IDS.join(',')})`;
const STATE_COLUMNS = 'chain_id,contract_address,last_indexed_block,last_confirmed_block,confirmation_depth,total_events_indexed,last_indexed_at,status';
const TABLES = [
  'contract_events',
  'v41_artworks',
  'v41_auctions',
  'v41_bids',
  'v41_settlements',
  'v41_resale_listings'
];

function toNumber(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function chainKey(value) {
  return String(toNumber(value));
}

async function query(path, warnings) {
  try {
    return await supabaseRest(path) || [];
  } catch (error) {
    warnings.push({
      source: path.split('?')[0],
      code: error.code || 'QUERY_FAILED'
    });
    return [];
  }
}

function countByChain(rows = []) {
  return rows.reduce((counts, row) => {
    const key = chainKey(row.chain_id);
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function latestByChain(rows = []) {
  const latest = {};
  for (const row of rows) {
    const key = chainKey(row.chain_id);
    const current = latest[key];
    if (!current || toNumber(row.block_number) > toNumber(current.block_number)) {
      latest[key] = row;
    }
  }
  return latest;
}

// B-03: `lag_to_observed_block` measures the projection against its own newest
// row, so it reads 0 exactly when the indexer has stopped writing - nothing new
// arrives, nothing is behind anything, and a dead indexer looks perfectly
// healthy. The legacy chain has reported `lag: 0, stale_projection: false`
// since it was stopped in June.
//
// Liveness has to be measured against the clock instead. `last_indexed_at`
// advances on every processed block range rather than only when events are
// found, so a quiet chain still keeps it fresh; the poll interval is 15s.
const LIVENESS = Object.freeze({
  // Eight missed poll cycles, which also absorbs the 60s edge cache on this
  // response. Anything inside this is a normal indexer.
  HEALTHY_MAX_SECONDS: 120,
  // Ten minutes with no processed range is not a slow block. Something is
  // wrong and somebody should look.
  DEGRADED_MAX_SECONDS: 600,
  FUTURE_SKEW_SECONDS: 30,
  CACHE_SECONDS: 60
});

// A chain the project stopped on purpose is not an incident. Ethereum Sepolia
// is read-only legacy under canon 13 and its indexer is meant to be off.
function describeLiveness(state, nowMs) {
  const lastIndexedAt = state.last_indexed_at ? Date.parse(state.last_indexed_at) : NaN;
  const ageSeconds = Number.isFinite(lastIndexedAt) && lastIndexedAt <= nowMs + LIVENESS.FUTURE_SKEW_SECONDS * 1000
    ? Math.max(0, Math.round((nowMs - lastIndexedAt) / 1000))
    : null;

  let liveness;
  if (state.status === 'stopped') liveness = Number(state.chain_id) === 11155111 ? 'stopped_by_design' : 'stalled';
  else if (state.status !== 'running' || ageSeconds === null) liveness = 'unknown';
  else if (ageSeconds <= LIVENESS.HEALTHY_MAX_SECONDS) liveness = 'healthy';
  else if (ageSeconds <= LIVENESS.DEGRADED_MAX_SECONDS) liveness = 'degraded';
  else liveness = 'stalled';

  return {
    liveness,
    seconds_since_last_indexed: ageSeconds,
    // Stated in the response so a reader is not comparing against a number they
    // had to find in the source, and so the runbook cannot drift from the code.
    healthy_within_seconds: LIVENESS.HEALTHY_MAX_SECONDS,
    degraded_within_seconds: LIVENESS.DEGRADED_MAX_SECONDS,
    // This response is edge-cached, so an age can be up to this much older than
    // the truth.
    response_max_age_seconds: LIVENESS.CACHE_SECONDS
  };
}

function summarizeLatest(row) {
  if (!row) return null;
  return {
    block_number: toNumber(row.block_number),
    event_name: row.event_name || null,
    artwork_id: row.artwork_id || null,
    auction_id: row.auction_id || null,
    transaction_hash: row.transaction_hash || null,
    indexed_at: row.indexed_at || row.last_updated_at || null
  };
}

function buildChainStatus(stateRows, tableRows, nowMs = Date.now()) {
  const stateByChain = Object.fromEntries(
    stateRows.map(row => [chainKey(row.chain_id), row])
  );
  const latestRows = Object.fromEntries(
    Object.entries(tableRows).map(([table, rows]) => [table, latestByChain(rows)])
  );
  const counts = Object.fromEntries(
    Object.entries(tableRows).map(([table, rows]) => [table, countByChain(rows)])
  );

  return PUBLIC_CHAIN_IDS.map(chainId => {
    const key = String(chainId);
    const state = stateByChain[key] || {};
    const latestObservedBlock = Math.max(
      toNumber(state.last_indexed_block),
      ...TABLES.map(table => toNumber(latestRows[table]?.[key]?.block_number))
    );
    const lastIndexedBlock = toNumber(state.last_indexed_block);
    const staleProjection = latestObservedBlock > lastIndexedBlock;

    return {
      chain_id: chainId,
      contract_address: state.contract_address || null,
      status: state.status || 'unknown',
      last_indexed_block: lastIndexedBlock,
      last_confirmed_block: toNumber(state.last_confirmed_block),
      confirmation_depth: toNumber(state.confirmation_depth),
      total_events_indexed: toNumber(state.total_events_indexed),
      last_indexed_at: state.last_indexed_at || null,
      ...describeLiveness(state, nowMs),
      latest_observed_block: latestObservedBlock,
      lag_to_observed_block: Math.max(0, latestObservedBlock - lastIndexedBlock),
      stale_projection: staleProjection,
      rows: TABLES.reduce((acc, table) => {
        acc[table] = counts[table]?.[key] || 0;
        return acc;
      }, {}),
      latest: TABLES.reduce((acc, table) => {
        acc[table] = summarizeLatest(latestRows[table]?.[key]);
        return acc;
      }, {})
    };
  });
}

export { LIVENESS, describeLiveness, buildChainStatus };

async function ordinaryStatus(chainId, core, options, res) {
  const columns = 'chain_id,core_address,nft_address,observed_at,through_block,through_hash,registration_through_block,nft_through_block,block_number,log_index,transaction_hash,event_name';
  const rows = await supabaseRest('ordinary_worker_checkpoint?' + new URLSearchParams({
    select: columns, chain_id: 'eq.' + chainId, core_address: 'eq.' + core, nft_address: 'eq.' + receiptIssuer.nft, limit: 2
  }), options);
  const unavailable = () => res.status(503).json({ error: 'ISSUER_STATUS_UNAVAILABLE' });
  if (!Array.isArray(rows) || rows.length !== 1) return unavailable();
  const [row] = rows;
  const block = parseHealthCount(row?.through_block);
  const age = Date.now() - Date.parse(row?.observed_at);
  const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && !/^0x0+$/.test(value);
  if (!row || row.chain_id !== chainId || row.core_address !== core || row.nft_address !== receiptIssuer.nft ||
      !Number.isFinite(block) || block === 0 || !hash(row.through_hash) ||
      parseHealthCount(row.registration_through_block) !== block || parseHealthCount(row.nft_through_block) !== block ||
      !Number.isFinite(age) || age < 0 || age > LIVENESS.HEALTHY_MAX_SECONDS * 1000) return unavailable();
  const eventBlock = parseHealthCount(row.block_number);
  const eventLog = parseHealthCount(row.log_index);
  let event = null;
  if (![row.event_name, row.block_number, row.log_index, row.transaction_hash].every(field => field === null)) {
    if (!['ArtworkRegistered', 'AuctionSettled', 'ResalePurchased'].includes(row.event_name) || !hash(row.transaction_hash) ||
        !Number.isFinite(eventBlock) || eventBlock > block || !Number.isFinite(eventLog)) return unavailable();
    event = { contract_address: core, event_name: row.event_name, transaction_hash: row.transaction_hash, block_number: eventBlock, log_index: eventLog };
  }
  return res.status(200).json({ success: true, source: 'issuer_indexer_status',
    scope: { chain_id: chainId, core_address: core, nft_address: row.nft_address },
    indexer: { chain_id: chainId, contract_address: core, status: 'running', liveness: 'healthy',
      finality: 'finalized', finalized_block_hash: row.through_hash, registration_through_block: block, nft_through_block: block,
      last_indexed_at: row.observed_at, last_indexed_block: block, last_confirmed_block: block,
      seconds_since_last_indexed: Math.floor(age / 1000), healthy_within_seconds: LIVENESS.HEALTHY_MAX_SECONDS, response_max_age_seconds: 0 },
    latest_core_event: event });
}

async function issuerStatus(params, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const chainId = PUBLIC_CHAIN_IDS.find(id => String(id) === params.chain_id);
  const core = typeof params.core_address === 'string' && normalizeWallet(params.core_address);
  if (!chainId || !core || /^0x0{40}$/.test(core) || Object.hasOwn(params, 'nft_address')) {
    return res.status(400).json({ error: 'INVALID_INDEXER_SCOPE' });
  }
  const unavailable = () => res.status(503).json({ error: 'ISSUER_STATUS_UNAVAILABLE' });
  const options = { signal: AbortSignal.timeout(5000) };
  try {
    if (chainId === receiptIssuer.chain && core === receiptIssuer.core && process.env.ARTSOUL_ORDINARY_STATUS_ENABLED === 'true') {
      return await ordinaryStatus(chainId, core, options, res);
    }
    // The deployed checkpoint table allows a single Core per chain. A new
    // issuer must never inherit the previous Core's heartbeat or cursor.
    const states = await supabaseRest(`indexer_state?select=${STATE_COLUMNS}&chain_id=eq.${chainId}&limit=2`, options);
    if (!Array.isArray(states) || states.length > 1) return unavailable();
    const state = states[0];
    if (!state || Number(state.chain_id) !== chainId || state.contract_address?.toLowerCase() !== core) {
      return res.status(404).json({ error: 'ISSUER_NOT_INDEXED' });
    }
    const indexed = parseHealthCount(state.last_indexed_block);
    const confirmed = parseHealthCount(state.last_confirmed_block);
    const depth = parseHealthCount(state.confirmation_depth);
    if (![indexed, confirmed, depth].every(Number.isFinite) || confirmed > indexed || depth === 0) return unavailable();
    // Materialized artwork and auction tables are chain-scoped. Only raw
    // logs with a recorded emitter can supply an issuer-specific observation.
    const events = await supabaseRest('contract_events?select=chain_id,contract_address,event_name,block_number,log_index,transaction_hash,indexed_at' +
      `&chain_id=eq.${chainId}&contract_address=eq.${core}&block_number=lte.${confirmed}&order=block_number.desc,log_index.desc&limit=1`, options);
    if (!Array.isArray(events) || events.length > 1) return unavailable();
    const event = events[0];
    if (events.length && (!event || event.contract_address !== core || Number(event.chain_id) !== chainId ||
        !(parseHealthCount(event.block_number) <= confirmed) || !Number.isFinite(parseHealthCount(event.log_index)) ||
        !/^0x[0-9a-f]{64}$/i.test(event.transaction_hash))) return unavailable();
    const scope = { chain_id: chainId, core_address: core };
    return res.status(200).json({
      success: true,
      source: 'issuer_indexer_status',
      scope,
      indexer: {
        chain_id: chainId, contract_address: core, status: state.status, last_indexed_at: state.last_indexed_at,
        last_indexed_block: indexed, last_confirmed_block: confirmed, confirmation_depth: depth,
        ...describeLiveness(state, Date.now()), response_max_age_seconds: 0
      },
      latest_core_event: event ? { ...summarizeLatest(event), contract_address: core, log_index: parseHealthCount(event.log_index) } : null
    });
  } catch {
    return unavailable();
  }
}

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['GET'])) return;
  const params = req.query || {};
  if (['chain_id', 'core_address', 'nft_address'].some(key => Object.hasOwn(params, key))) {
    return issuerStatus(params, res);
  }
  if (process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true') {
    return issuerStatus({ chain_id: String(receiptIssuer.chain), core_address: receiptIssuer.core }, res);
  }

  try {
    const warnings = [];
    const stateRows = await query(
      `indexer_state?select=${STATE_COLUMNS}&chain_id=${CHAIN_FILTER}&order=chain_id.asc`,
      warnings
    );
    const tableRows = {
      contract_events: await query(
        `contract_events?select=chain_id,block_number,event_name,transaction_hash,indexed_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      ),
      v41_artworks: await query(
        `v41_artworks?select=chain_id,artwork_id,block_number,transaction_hash,indexed_at,last_updated_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      ),
      v41_auctions: await query(
        `v41_auctions?select=chain_id,auction_id,artwork_id,block_number,transaction_hash,indexed_at,last_updated_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      ),
      v41_bids: await query(
        `v41_bids?select=chain_id,block_number,transaction_hash,indexed_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      ),
      v41_settlements: await query(
        `v41_settlements?select=chain_id,auction_id,artwork_id,block_number,transaction_hash,indexed_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      ),
      v41_resale_listings: await query(
        `v41_resale_listings?select=chain_id,token_id,block_number,transaction_hash,indexed_at&chain_id=${CHAIN_FILTER}&order=block_number.desc&limit=200`,
        warnings
      )
    };

    const chains = buildChainStatus(stateRows, tableRows);
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${LIVENESS.CACHE_SECONDS}, must-revalidate`);
    res.status(200).json({
      success: true,
      source: 'indexer_projection_status',
      chains,
      warnings
    });
  } catch (error) {
    sendError(res, error);
  }
}
