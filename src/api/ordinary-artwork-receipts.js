import { supabaseRest } from './backend.js';
import { readNftOwnershipConfig } from './nft-ownership.js';

// The live catalog keeps its normal ownership reader. The optional receipt
// view serves only the separately reviewed Base Sepolia issuer during cutover.
export const receiptIssuer = Object.freeze({ chain: 84532, core: '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2',
  nft: '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c' });
export function useOrdinaryReceipts({ chain, core, nft }) {
  if (chain !== receiptIssuer.chain || core !== receiptIssuer.core || nft !== receiptIssuer.nft) return false;
  const active = readNftOwnershipConfig();
  return active?.coreAddress !== core || active?.nftAddress !== nft;
}

const wallet = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value) && !/^0x0+$/.test(value);
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value) && !/^0x0+$/.test(value);
const uint = value => typeof value === 'string' && /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) < 2n ** 256n;
const index = value => Number.isSafeInteger(value) && value >= 0;
const saleFields = ['auction_id', 'token_id', 'price_wei', 'first_collector', 'sale_hash', 'sale_block', 'sale_log', 'mint_log', 'mint_time'];

async function readRows({ chain, core, nft }, filters, limit, count = false) {
  const select = 'chain_id,core_address,nft_address,artwork_id::text,creator,block_number,log_index,transaction_hash,' +
    'auction_id::text,token_id::text,price_wei::text,first_collector,sale_hash,sale_block,sale_log,mint_log,mint_time';
  try {
    const response = await supabaseRest('ordinary_artwork_receipts?' + new URLSearchParams({
      select, chain_id: 'eq.' + chain, core_address: 'eq.' + core, nft_address: 'eq.' + nft,
      ...filters, limit
    }), count ? { headers: { Prefer: 'count=estimated' }, includeContentRange: true } : {});
    const rows = count ? response.data : response;
    if (!Array.isArray(rows) || rows.length > limit) throw new Error();
    for (const row of rows) {
      if (row.chain_id !== chain || row.core_address !== core || row.nft_address !== nft || !uint(row.artwork_id) ||
        !wallet(row.creator) || !index(row.block_number) || !index(row.log_index) || !hash(row.transaction_hash)) throw new Error();
      if (saleFields.every(field => row[field] === null)) continue;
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

export async function readOrdinaryReceipts(lookup) {
  const { rows } = await readRows(lookup, { artwork_id: 'eq.' + lookup.artworkId }, 2);
  if (rows.length > 1 || (rows.length && rows[0].artwork_id !== lookup.artworkId)) throw unavailable();
  return rows[0] || null;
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
