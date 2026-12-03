import { supabaseRest } from './backend.js';
import { readNftOwnershipBoundary, readNftOwnershipConfig } from './nft-ownership.js';

// The live catalog keeps its normal ownership reader. The optional receipt
// view serves only the separately reviewed Base Sepolia issuer during cutover.
export const receiptIssuer = Object.freeze({ chain: 84532, core: '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2',
  nft: '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c' });
export async function ordinaryReceiptRoute(lookup, { movements = false } = {}) {
  const { chain, core, nft } = lookup;
  if (chain !== receiptIssuer.chain || core !== receiptIssuer.core || nft !== receiptIssuer.nft) return null;
  // The shared database still has chain-only legacy projections. They cannot
  // supply visibility, current ownership or lifecycle for this catalog.
  if (process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true') return { partial: true, work: await readOrdinaryReceipts(lookup, { movements }) };
  const active = readNftOwnershipConfig();
  if (active?.coreAddress !== core || active?.nftAddress !== nft) return { partial: true, work: await readOrdinaryReceipts(lookup) };
  let boundary;
  try { boundary = await readNftOwnershipBoundary(); }
  catch (error) {
    const work = await readOrdinaryReceipts(lookup);
    if (!work) throw error;
    return { partial: true, work };
  }
  if (boundary?.config.coreAddress !== core || boundary.config.nftAddress !== nft) throw unavailable();
  const work = await readOrdinaryReceipts(lookup);
  return { boundary, work, partial: Boolean(work && Number(boundary.confirmed_through) < (work.sale_block ?? work.block_number)) };
}

// Both sources must describe the same signed registration and, when present,
// settlement. An explicitly incomplete history can still show the receipt.
export function historyCoversOrdinaryReceipt(work, history) {
  if (!history?.lifecycle_available) return false;
  const registration = history.lifecycle[0];
  if (registration.transaction_hash !== work.transaction_hash || registration.block_number !== work.block_number ||
      registration.log_index !== work.log_index || registration.event_data.creator?.toLowerCase() !== work.creator) throw unavailable();
  const proof = history.rows[0];
  const sale = history.lifecycle.find(event => event.event_name === 'SettlementCompleted');
  if (!work.token_id) return !history.artworks[0].minted || Boolean(proof.verified && sale);
  if (!proof.verified || !sale) return false;
  if (sale.transaction_hash !== work.sale_hash || sale.block_number !== work.sale_block || sale.log_index !== work.sale_log ||
      String(sale.event_data.auctionId) !== work.auction_id || String(sale.event_data.tokenId) !== work.token_id ||
      String(sale.event_data.finalPrice) !== work.price_wei || sale.event_data.winner?.toLowerCase() !== work.first_collector ||
      proof.token_id !== work.token_id || proof.first_collector_address !== work.first_collector) throw unavailable();
  return true;
}

const wallet = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value) && !/^0x0+$/.test(value);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && !/^0x0+$/.test(value);
const uint = value => typeof value === 'string' && /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) < 2n ** 256n;
const index = value => Number.isSafeInteger(value) && value >= 0;
const saleFields = ['auction_id', 'token_id', 'price_wei', 'first_collector', 'sale_hash', 'sale_block', 'sale_log', 'mint_log', 'mint_time'];

const auctionFields = ['open_hash', 'open_block', 'open_log', 'open_time', 'start_wei', 'duration_seconds', 'close_log', 'payment_deadline'];

const tokenFields = ['token_owner', 'token_last_block', 'token_last_log', 'token_through_block', 'token_through_hash'];

function validateTokenHistory(row, movements) {
  if (typeof row.token_moved !== 'boolean' || typeof row.transfer_pending !== 'boolean' ||
      (row.transfer_pending && (!row.token_moved || !row.token_owner || row.history_block))) throw unavailable();
  if (tokenFields.every(key => row[key] === null)) {
    if (movements && (!Array.isArray(row.token_movements) || row.token_movements.length)) throw unavailable();
    return;
  }
  const { token_last_block: lastBlock, token_last_log: lastLog } = row;
  if (!row.token_id || !wallet(row.token_owner) || !hash(row.token_through_hash) ||
      ![lastBlock, lastLog, row.token_through_block].every(index) || lastBlock < row.sale_block ||
      lastBlock > row.token_through_block || (lastBlock === row.sale_block && lastLog < row.mint_log)) throw unavailable();
  const moved = lastBlock !== row.sale_block || lastLog !== row.mint_log;
  if ((!row.transfer_pending && moved !== row.token_moved) || (!moved && row.token_owner !== row.first_collector)) throw unavailable();
  if (row.history_block === row.token_through_block && row.history_hash !== row.token_through_hash) throw unavailable();
  if (!movements) return;
  if (!Array.isArray(row.token_movements) || row.token_movements.length > 201) throw unavailable();
  let owner = row.first_collector, block = row.sale_block, log = row.mint_log;
  for (const event of row.token_movements) {
    if (!hash(event.transaction_hash) || !wallet(event.to_wallet) || event.from_wallet !== owner ||
        !index(event.block_number) || !index(event.log_index) || event.block_number > lastBlock ||
        event.block_number < block || (event.block_number === block && event.log_index <= log) ||
        !(Date.parse(event.block_time) >= Date.parse(row.mint_time)) ||
        (event.resale_wei !== null && (!uint(event.resale_wei) || event.log_index <= 1 || event.from_wallet === event.to_wallet))) throw unavailable();
    owner = event.to_wallet; block = event.block_number; log = event.log_index;
  }
  if (row.token_movements.length <= 200 && (block !== lastBlock || log !== lastLog || owner !== row.token_owner)) throw unavailable();
}

export function receiptOwnership(work) {
  if (work.transfer_pending) return null;
  if (work.token_owner && (work.token_moved || !work.history_block || work.token_through_block > work.history_block)) {
    return { address: work.token_owner, block: work.token_through_block };
  }
  if (work.history_block && !work.token_moved) return { address: work.first_collector, block: work.history_block, time: work.history_time };
  return null;
}

async function readRows({ chain, core, nft }, filters, limit, count = false, auctionEvents = false, movements = false, omitTokenView = false) {
  const select = 'chain_id,core_address,nft_address,artwork_id::text,creator,block_number,log_index,transaction_hash,' +
    'auction_id::text,token_id::text,price_wei::text,first_collector,sale_hash,sale_block,sale_log,mint_log,mint_time';
  try {
    const activeCatalog = process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true';
    const history = activeCatalog && process.env.ARTSOUL_ORDINARY_HISTORY_CHECKPOINT_ENABLED === 'true';
    const tokenHistory = activeCatalog && !omitTokenView && process.env.ARTSOUL_ORDINARY_TOKEN_HISTORY_ENABLED === 'true';
    const view = tokenHistory ? 'ordinary_catalog_token_asof' : history ? 'ordinary_catalog_history_receipts' : activeCatalog ? 'ordinary_catalog_receipts'
      : auctionEvents ? 'ordinary_artwork_auction_receipts' : 'ordinary_artwork_receipts';
    const withAuction = auctionEvents || history;
    const fields = withAuction ? select + ',open_hash,open_block,open_log,open_time,start_wei::text,duration_seconds,close_log,payment_deadline' : select;
    const response = await supabaseRest(view + '?' + new URLSearchParams({
      select: fields + (activeCatalog ? ',metadata_uri_hex,catalog_title' : '') +
        (history ? ',bid_hash,bid_block,bid_log,extended_log,bid_time,new_deadline,history_block,history_hash,history_time' : '') +
        (tokenHistory ? ',transfer_pending,token_moved,' + tokenFields.join(',') + (movements ? ',token_movements' : '') : ''),
      chain_id: 'eq.' + chain, core_address: 'eq.' + core, nft_address: 'eq.' + nft,
      ...filters, limit
    }), count ? { headers: { Prefer: activeCatalog ? 'count=exact' : 'count=estimated' }, includeContentRange: true } : {}).catch(error => {
      if (tokenHistory && ['42P01','PGRST204','PGRST205'].includes(error.details?.code)) return null;
      throw error;
    });
    if (response === null && tokenHistory) return readRows({ chain, core, nft }, filters, limit, count, auctionEvents, movements, true);
    const rows = count ? response.data : response;
    if (!Array.isArray(rows) || rows.length > limit) throw new Error();
    for (const row of rows) {
      if (history && row.bid_hash !== null && (!hash(row.bid_hash) || row.artwork_id!=='1' || row.token_id!=='1' ||
          row.auction_id!=='1' || ![row.open_block,row.bid_block,row.bid_log,row.extended_log,row.sale_block].every(index) ||
          !(row.open_block<row.bid_block && row.bid_block<row.sale_block && row.extended_log===row.bid_log+1) ||
          !(Date.parse(row.open_time)<Date.parse(row.bid_time) && Date.parse(row.bid_time)<Date.parse(row.new_deadline) &&
            Date.parse(row.new_deadline)<Date.parse(row.mint_time)))) throw new Error();
      if (history && row.history_block !== null && (!row.bid_hash || !index(row.history_block) || row.history_block<row.sale_block ||
          !hash(row.history_hash) || !(Date.parse(row.history_time)>=Date.parse(row.mint_time)))) throw new Error();
      if (activeCatalog && (typeof row.metadata_uri_hex !== 'string' || row.metadata_uri_hex.length > 4096 ||
          !/^(?:[0-9a-f]{2})+$/.test(row.metadata_uri_hex) ||
          !(row.catalog_title === null || typeof row.catalog_title === 'string'))) throw new Error();
      if (row.chain_id !== chain || row.core_address !== core || row.nft_address !== nft || !uint(row.artwork_id) ||
        !wallet(row.creator) || !index(row.block_number) || !index(row.log_index) || !hash(row.transaction_hash)) throw new Error();
      const noSale = saleFields.every(field => row[field] === null);
      if (tokenHistory) validateTokenHistory(row, movements);
      if (withAuction && !auctionFields.every(field => row[field] === null)) {
        if (noSale || !hash(row.open_hash) || !index(row.open_block) || !index(row.open_log) || !index(row.close_log) ||
            row.open_block < row.block_number || (row.open_block === row.block_number && row.open_log <= row.log_index) ||
            row.open_block > row.sale_block || (row.open_block === row.sale_block && row.open_log >= row.close_log) ||
            row.close_log >= row.mint_log || !uint(row.start_wei) || !uint(row.price_wei) || BigInt(row.start_wei) > BigInt(row.price_wei) ||
            ![86400,129600,172800].includes(row.duration_seconds) ||
            !(Date.parse(row.open_time) < Date.parse(row.mint_time) && Date.parse(row.mint_time) < Date.parse(row.payment_deadline))) throw new Error();
      }
      if (noSale) continue;
      if (![row.auction_id, row.token_id, row.price_wei].every(uint) || !wallet(row.first_collector) || !hash(row.sale_hash) ||
        ![row.sale_block, row.sale_log, row.mint_log].every(index) || row.mint_log >= row.sale_log ||
        row.sale_block < row.block_number || (row.sale_block === row.block_number && row.mint_log <= row.log_index) ||
        typeof row.mint_time !== 'string' || !Number.isFinite(Date.parse(row.mint_time))) throw new Error();
    }
    return { rows, contentRange: count ? response.contentRange : null };
  } catch { throw unavailable(); }
}

function unavailable() {
  return Object.assign(new Error('Artwork receipts are temporarily unavailable.'), { statusCode: 503, code: 'ARTWORKS_UNAVAILABLE' });
}

export async function readOrdinaryReceipts(lookup, { movements = false } = {}) {
  const auctionEvents = process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true' ||
    process.env.ARTSOUL_ORDINARY_AUCTION_RECEIPTS_ENABLED === 'true';
  const { rows } = await readRows(lookup, { artwork_id: 'eq.' + lookup.artworkId }, 2, false, auctionEvents, movements);
  if (rows.length > 1 || (rows.length && rows[0].artwork_id !== lookup.artworkId)) throw unavailable();
  return rows[0] || null;
}

export async function activeOrdinaryReceiptPage({ limit, before, creator, artworkId, artworkIds, search }) {
  if (process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG !== 'true' || process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED !== 'true' ||
      process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== receiptIssuer.core ||
      process.env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== receiptIssuer.nft) throw unavailable();
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (before != null && !uint(before)) ||
      (artworkId != null && !uint(artworkId)) ||
      (artworkIds != null && (!Array.isArray(artworkIds) || !artworkIds.length || artworkIds.length > 20 ||
        artworkIds.some(id => !uint(id)) || artworkId || before)) || (creator != null && !wallet(creator)) ||
      (search != null && (typeof search !== 'string' || !search.trim() || [...search].length > 100))) {
    throw Object.assign(new Error('Invalid artwork catalog request.'), { statusCode: 400, code: 'INVALID_ARTWORK_LOOKUP' });
  }
  if (before && artworkId && BigInt(artworkId) >= BigInt(before)) return { rows: [], hasMore: false };
  const filters = { order: 'artwork_id.desc' };
  if (artworkId) filters.artwork_id = 'eq.' + artworkId;
  else if (artworkIds) filters.artwork_id = 'in.(' + artworkIds.join(',') + ')';
  else if (before) filters.artwork_id = 'lt.' + before;
  if (creator) filters.creator = 'eq.' + creator;
  // PostgREST imatch maps to a case-insensitive PostgreSQL regex. Search text
  // is a literal substring, including any metacharacters the visitor enters.
  if (search) filters.catalog_title = 'imatch.' + search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const { rows, contentRange } = await readRows(receiptIssuer, filters, limit + 1, true, true);
  let previous = before;
  for (const row of rows) {
    if ((previous && BigInt(row.artwork_id) >= BigInt(previous)) ||
        (artworkId && row.artwork_id !== artworkId) || (artworkIds && !artworkIds.includes(row.artwork_id)) ||
        (creator && row.creator !== creator)) throw unavailable();
    previous = row.artwork_id;
  }
  const range = /^(?:(0)-(\d+)|(\*))\/(\d+)$/.exec(contentRange || '');
  if (!range || (rows.length === 0 ? !range[3] || Number(range[4]) !== 0 :
    !range[1] || Number(range[2]) !== rows.length - 1 || Number(range[4]) < rows.length)) throw unavailable();
  return { rows: rows.slice(0, limit), hasMore: Number(range[4]) > Math.min(rows.length, limit) };
}

export async function readOrdinaryReceiptPage(query) {
  const before = query.before_artwork_id;
  if ((before !== undefined && !uint(before)) || Object.keys(query).some(key => !['view', 'before_artwork_id'].includes(key))) {
    throw Object.assign(new Error('Invalid registration page.'), { statusCode: 400, code: 'INVALID_ARTWORK_LOOKUP' });
  }
  const pageSize = 6;
  const { rows, contentRange } = await readRows(receiptIssuer, { order: 'artwork_id.desc', ...(before && { artwork_id: 'lt.' + before }) }, pageSize + 1, true);
  let previous = before;
  for (const row of rows) {
    if (previous && BigInt(row.artwork_id) >= BigInt(previous)) throw unavailable();
    previous = row.artwork_id;
  }
  const data = rows.slice(0, pageSize).map(row => ({
    id: `v41:${row.chain_id}:${row.artwork_id}`, chain_id: row.chain_id, core_address: row.core_address, nft_address: row.nft_address,
    artwork_id: row.artwork_id, creator: row.creator, block_number: row.block_number, registration_log_index: row.log_index,
    transaction_hash: row.transaction_hash, token_id: row.token_id, mint_transaction_hash: row.sale_hash
  }));
  const last = data.at(-1)?.artwork_id;
  // For a platform row cap smaller than the requested window, PostgREST
  // counts exactly through the cap. The count and rows share a snapshot.
  let more = rows.length > pageSize;
  if (!more && last && last !== '1') {
    const range = /^0-(\d+)\/(\d+)$/.exec(contentRange || '');
    if (!range || Number(range[1]) !== rows.length - 1 || Number(range[2]) < rows.length) throw unavailable();
    more = Number(range[2]) > rows.length;
  }
  return { success: true, source: 'ordinary_artwork_receipts', data, next_before_artwork_id: more ? last : null };
}
