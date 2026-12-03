import { createHash } from 'node:crypto';
import { allowMethods, normalizeWallet, sendError, supabaseRest } from '../../backend.js';
import { PUBLIC_PROFILE_SOURCE, PUBLIC_PROFILE_SELECT, publicProfile } from '../../profile-fields.js';
import { readActiveOrdinaryCatalog, readVisibleArtworkCards } from './artworks.js';
import { receiptIssuer } from '../../ordinary-artwork-receipts.js';
import { readWithNftOwnershipResponse } from '../../nft-ownership.js';

const CATEGORIES = ['artworks', 'auctions', 'artists'];
const artworkNumber = /^(?:artwork[: ]+)?#?([0-9]+)$/i;
const validId = value => typeof value === 'string' && /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) < 2n ** 256n;
const invalid = () => Object.assign(new Error('Enter a valid search and category.'), { code: 'INVALID_SEARCH', statusCode: 400 });
const fingerprint = (query, category) => createHash('sha256').update(JSON.stringify([query, category])).digest('hex').slice(0, 24);

function parse(req, catalog = '') {
  const raw = req.query?.q;
  if (typeof raw !== 'string') throw invalid();
  const query = raw.trim().replace(/\s+/gu, ' ');
  const category = req.query?.category ?? 'all';
  if (!query || [...query].length > 100 || /[\u0000-\u001f\u007f]/u.test(query) ||
      !['all', ...CATEGORIES].includes(category)) throw invalid();
  const explicit = query.match(artworkNumber);
  if (explicit ? !validId(explicit[1]) : [...query].length < 2) throw invalid();
  let before = null;
  if (req.query?.cursor !== undefined) {
    const value = req.query.cursor;
    if (category === 'all' || typeof value !== 'string' || value.length > 400 || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid();
    try {
      const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      if (decoded.v !== 1 || decoded.q !== fingerprint(query, category) || (decoded.catalog ?? '') !== catalog ||
          (category === 'artists' ? typeof decoded.k !== 'string' || !/^0x[0-9a-f]{40}$/.test(decoded.k) : !validId(decoded.k))) throw invalid();
      before = decoded.k;
    } catch { throw invalid(); }
  }
  return { query, category, before };
}

async function activeSearch(input, catalog) {
  const { query, category, before } = input;
  const limit = category === 'all' ? 5 : 20;
  const groups = Object.fromEntries(CATEGORIES.map(key => [key, { items: [], hasMore: false }]));
  const artworkId = query.match(artworkNumber)?.[1];
  const wallet = normalizeWallet(query);
  let next;
  const jobs = [];
  if (category === 'artworks' || category === 'all') jobs.push((async () => {
    const page = await readActiveOrdinaryCatalog({ limit, ...(before && { before }),
      ...(artworkId ? { artworkId } : wallet ? { creator: wallet } : { search: query }) });
    groups.artworks = { items: page.data, hasMore: page.hasMore };
    if (category === 'artworks' && page.hasMore) next = page.nextBefore;
  })());
  if ((category === 'artists' || category === 'all') && !artworkId) jobs.push((async () => {
    const params = new URLSearchParams({ select: PUBLIC_PROFILE_SELECT, order: 'wallet_address.desc', limit: String(limit + 1),
      profile_content_hidden: 'eq.false' });
    if (wallet) params.append('wallet_address', 'eq.' + wallet);
    else if (/^[\p{L}\p{N} .-]+$/u.test(query)) params.set('username', 'ilike.*' + query + '*');
    else params.set('username', 'eq.' + query);
    if (before) params.append('wallet_address', 'lt.' + before);
    const rows = await supabaseRest(PUBLIC_PROFILE_SOURCE + '?' + params);
    if (!Array.isArray(rows) || rows.length > limit + 1 || rows.some(row => row?.profile_content_hidden !== false ||
        !/^0x[0-9a-f]{40}$/.test(row.wallet_address))) throw new Error('Public profiles unavailable');
    groups.artists = { items: rows.slice(0, limit).map(publicProfile), hasMore: rows.length > limit };
    if (category === 'artists' && groups.artists.hasMore) next = groups.artists.items.at(-1).wallet_address;
  })());
  // Registration and settlement receipts alone cannot establish which auctions are still live.
  if (category === 'all' || category === 'auctions') groups.auctions.unavailable = true;
  await Promise.all(jobs);
  return { query, category, groups, nextCursor: next ? Buffer.from(JSON.stringify({
    v: 1, catalog, q: fingerprint(query, category), k: next
  })).toString('base64url') : null };
}

export default async function searchHandler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!allowMethods(req, res, ['GET'])) return;
  try {
    const active = process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true';
    const input = parse(req, active ? receiptIssuer.core : '');
    const core = normalizeWallet(process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA);
    if (process.env.ARTSOUL_SEARCH_ENABLED !== 'true' || !core || /^0x0{40}$/.test(core)) {
      throw Object.assign(new Error('Search is not available yet. Please try again later.'), { code: 'SEARCH_UNAVAILABLE', statusCode: 503 });
    }
    if (active) {
      if (core !== receiptIssuer.core || normalizeWallet(process.env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA) !== receiptIssuer.nft ||
          process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED !== 'true') throw new Error('Active catalog configuration mismatch');
      return res.status(200).json(await activeSearch(input, core));
    }
    const requireSearchConfig = () => {
      if (process.env.ARTSOUL_SEARCH_ENABLED !== 'true' || normalizeWallet(process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA) !== core) {
        throw new Error('Search configuration changed');
      }
    };
    const read = async responseScope => {
    requireSearchConfig();
    const limit = input.category === 'all' ? 5 : 20;
    const selected = input.category === 'all' ? CATEGORIES : [input.category];
    const pages = await Promise.all(selected.map(async category => {
      const rows = await supabaseRest('rpc/search_public_artworks', {
        method: 'POST', body: { p_query: input.query, p_category: category, p_core_address: core,
          p_before: input.before, p_limit: limit + 1 }
      });
      if (!Array.isArray(rows) || rows.length > limit + 1 || rows.some((row, index) =>
        (category === 'artists' ? !/^0x[0-9a-f]{40}$/.test(row.result_key) : !validId(row.result_key)) ||
        (index > 0 && (category === 'artists' ? row.result_key >= rows[index - 1].result_key :
          BigInt(row.result_key) >= BigInt(rows[index - 1].result_key))))) throw new Error('Invalid search response');
      return { category, keys: rows.slice(0, limit).map(row => row.result_key), hasMore: rows.length > limit };
    }));
    const artworkIds = [...new Set(pages.filter(page => page.category !== 'artists').flatMap(page => page.keys))];
    const artistIds = pages.find(page => page.category === 'artists')?.keys || [];
    const [cards, profiles] = await Promise.all([
      artworkIds.length ? readVisibleArtworkCards(84532, artworkIds, core, responseScope) : [],
      artistIds.length ? supabaseRest(`${PUBLIC_PROFILE_SOURCE}?wallet_address=in.(${artistIds.join(',')})&select=${PUBLIC_PROFILE_SELECT}&limit=${artistIds.length}`) : []
    ]);
    if (!Array.isArray(profiles) || profiles.some(profile => !artistIds.includes(profile.wallet_address))) throw new Error('Invalid search profiles');
    const byArtwork = new Map(cards.map(card => [card.artwork_id, card]));
    const byArtist = new Map(profiles.map(profile => [profile.wallet_address, publicProfile(profile)]));
    const groups = Object.fromEntries(CATEGORIES.map(category => [category, { items: [], hasMore: false }]));
    for (const page of pages) {
      groups[page.category] = { hasMore: page.hasMore, items: page.keys.map(key => page.category === 'artists'
        ? byArtist.get(key) || publicProfile({ wallet_address: key }) : byArtwork.get(key)).filter(item => item &&
          (page.category !== 'auctions' || (item.status === 'auction' && Date.parse(item.auction_end_time) > Date.now()))) };
    }
    const page = pages[0];
    const nextCursor = input.category !== 'all' && page.hasMore ? Buffer.from(JSON.stringify({
      v: 1, q: fingerprint(input.query, input.category), k: page.keys.at(-1)
    })).toString('base64url') : null;
    requireSearchConfig();
    return { query: input.query, category: input.category, groups, nextCursor };
    };
    // Artist-only search does not read ownership or require an indexer marker.
    const data = input.category === 'artists' ? await read() : await readWithNftOwnershipResponse(read);
    requireSearchConfig();
    return res.status(200).json(data);
  } catch (error) {
    if (!['INVALID_SEARCH', 'SEARCH_UNAVAILABLE'].includes(error?.code)) {
      error = Object.assign(new Error('Search is temporarily unavailable. Please try again.'), { code: 'SEARCH_UNAVAILABLE', statusCode: 503 });
    }
    return sendError(res, error);
  }
}
