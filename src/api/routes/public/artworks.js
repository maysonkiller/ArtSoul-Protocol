import { allowMethods, normalizeWallet, sendError, supabaseRest, validateArtworkId } from '../../backend.js';
import { getModerationAccess } from '../../moderation-access.js';
import { PUBLIC_PROFILE_SOURCE } from '../../profile-fields.js';
import { readArtworkAuraKinds } from '../../platform-artwork-aura.js';
import { withCatalogMintOrigins } from '../../catalog-mint-origin.js';
import { receiptIssuer, activeOrdinaryReceiptPage, ordinaryReceiptRoute, historyCoversOrdinaryReceipt, readOrdinaryReceipts, readOrdinaryReceiptPage, receiptOwnership } from '../../ordinary-artwork-receipts.js';
import { earlierIssuer, earlierRecord } from '../../../ui/pilot-catalog.js';
import { readAuraBorderSetting } from '../../aura-border-setting.js';
import { allowedArtworkUrl, readArtworkMetadata } from '../../safe-artwork-fetch.js';
import { readAIValuation } from '../../../features/artwork/ai-valuation-values.js';
import { MULTIMEDIA_NFT_COVER } from '../../../config/upload-policy.js';
import { readNftHistory, readNftOwnershipConfig, readNftOwnershipBoundary, readNftOwnership, recheckNftOwnership, recheckNftOwnershipBoundary, readWithNftOwnershipRetry } from '../../nft-ownership.js';

const PUBLIC_CHAIN_IDS = [84532, 11155111];
// The active product chain. Ethereum Sepolia rows stay readable but are never
// what a short, chainless public URL refers to.
const CANONICAL_PUBLIC_CHAIN_ID = 84532;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const TABLES = [
  'v41_artworks',
  'v41_auctions',
  'v41_bids',
  'v41_settlements',
  'v41_resale_listings',
  'v41_resale_history',
  'v41_floor_history',
  'v41_trust_signals',
  'artwork_social_signals',
  'artwork_moderation_visibility'
];

function normalizeText(value) {
  return String(value ?? '').trim();
}

function toNumber(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function addressOrNull(value) {
  const text = normalizeText(value);
  if (!text || text.toLowerCase() === ZERO_ADDRESS.toLowerCase()) return null;
  return text;
}

function protocolId(value) {
  const text = normalizeText(value);
  return text && text !== '0' ? text : '';
}

function chainId(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function keyFor(chain, id) {
  return `${chain}:${id}`;
}

function weiToEth(...values) {
  const text = values.map(normalizeText).find(value => value && value !== '0');
  if (!text) return '0';

  try {
    const wei = BigInt(text);
    const base = 10n ** 18n;
    const whole = wei / base;
    const fraction = (wei % base).toString().padStart(18, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole.toString();
  } catch {
    const parsed = Number(text);
    return Number.isFinite(parsed) ? String(parsed) : '0';
  }
}

function timestampMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') {
    return value > 1000000000000 ? value : value * 1000;
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric > 1000000000000 ? numeric : numeric * 1000;
  }

  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function timestampSeconds(value) {
  const ms = timestampMs(value);
  return ms > 0 ? Math.floor(ms / 1000) : null;
}

function isAuctionAwaitingEnd(auction) {
  return auction?.status === 'active' &&
    timestampMs(auction.end_time) > 0 &&
    timestampMs(auction.end_time) <= Date.now();
}

function statusFromProjection(artwork, auction, resaleListing) {
  if (resaleListing?.active) return 'for_sale';
  if (isAuctionAwaitingEnd(auction)) return 'awaiting_end';
  if (auction?.status === 'active') return 'auction';
  if (auction?.status === 'settlement_pending') return 'settlement_pending';
  if (auction?.status === 'defaulted' || auction?.status === 'defaulted_no_bids') return 'defaulted';
  if (auction?.status === 'settled' || artwork?.minted) return 'sold';
  return 'registered';
}

function toHttpUri(uri) {
  const text = normalizeText(uri);
  if (!text) return '';
  if (text.startsWith('ipfs://')) {
    return `https://ipfs.io/ipfs/${text.slice('ipfs://'.length)}`;
  }
  if (text.startsWith('https://') || text.startsWith('http://')) {
    return text;
  }
  return '';
}

async function loadMetadata(metadataUri) {
  return readArtworkMetadata(metadataUri);
}

// Metadata files are immutable (uploads use unique timestamped names), so a
// successful read stays valid for the lifetime of the instance.
const metadataCache = new Map();
const METADATA_CACHE_MAX = 500;
const metadataPending = new Map();
const METADATA_CONCURRENCY = 8;
const METADATA_QUEUE_MAX = 400;
const METADATA_QUEUE_WAIT_MS = 5000;
const metadataQueue = [];
let metadataActive = 0;

function metadataBusy() {
  return Object.assign(new Error('Artwork metadata is temporarily busy. Please retry.'), {
    code: 'ARTWORKS_UNAVAILABLE', statusCode: 503
  });
}

function drainMetadataQueue() {
  while (metadataActive < METADATA_CONCURRENCY && metadataQueue.length) {
    const job = metadataQueue.shift();
    clearTimeout(job.timer);
    metadataActive += 1;
    Promise.resolve().then(() => loadMetadata(job.uri)).then(job.resolve, job.reject).finally(() => {
      metadataActive -= 1;
      drainMetadataQueue();
    });
  }
}

function queueMetadataRead(uri) {
  if (metadataQueue.length >= METADATA_QUEUE_MAX) return Promise.reject(metadataBusy());
  return new Promise((resolve, reject) => {
    const job = { uri, resolve, reject, timer: null };
    job.timer = setTimeout(() => {
      const index = metadataQueue.indexOf(job);
      if (index !== -1) {
        metadataQueue.splice(index, 1);
        reject(metadataBusy());
      }
    }, METADATA_QUEUE_WAIT_MS);
    metadataQueue.push(job);
    drainMetadataQueue();
  });
}

async function loadMetadataCached(metadataUri) {
  const key = normalizeText(metadataUri);
  if (!key) return {};
  if (metadataCache.has(key)) return metadataCache.get(key);
  if (metadataPending.has(key)) return metadataPending.get(key);

  const pending = queueMetadataRead(key).then(metadata => {
    if (metadata && Object.keys(metadata).length > 0) {
      if (metadataCache.size >= METADATA_CACHE_MAX) {
        metadataCache.delete(metadataCache.keys().next().value);
      }
      metadataCache.set(key, metadata);
    }
    return metadata;
  }).finally(() => {
    if (metadataPending.get(key) === pending) metadataPending.delete(key);
  });
  metadataPending.set(key, pending);
  return pending;
}

async function loadFeedMetadata(artworks) {
  const core = normalizeText(process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA).toLowerCase();
  const storagePrefix = normalizeText(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/$/, '') +
    '/storage/v1/object/public/artworks/';
  const candidates = artworks.filter(artwork => chainId(artwork.chain_id) === CANONICAL_PUBLIC_CHAIN_ID &&
    /^[1-9][0-9]{0,77}$/.test(String(artwork.artwork_id)) && BigInt(artwork.artwork_id) < 2n ** 256n &&
    /^0x[0-9a-f]{64}$/i.test(String(artwork.transaction_hash)) &&
    String(artwork.metadata_uri).startsWith(storagePrefix) && allowedArtworkUrl(artwork.metadata_uri));
  const indexed = new Map();
  if (process.env.ARTSOUL_SEARCH_ENABLED === 'true' && /^0x[0-9a-f]{40}$/.test(core) && core !== ZERO_ADDRESS) {
    // The existing read-only RPC checks the configured core, confirmed cursor,
    // current registration URI/transaction, and moderation visibility in one
    // database snapshot. Reuse that proof instead of fetching every original
    // metadata file again whenever a list's server instance starts cold. Only
    // this project's non-upsert upload store qualifies; external originals
    // retain their existing read behavior.
    await Promise.all(Array.from({ length: Math.ceil(candidates.length / 20) }, async (_, page) => {
      const batch = candidates.slice(page * 20, page * 20 + 20);
      const originals = new Map(batch.map(artwork => [String(artwork.artwork_id), artwork]));
      try {
        const data = await supabaseRest('rpc/read_public_search_cards', {
          method: 'POST', body: { p_artwork_ids: [...originals.keys()], p_core_address: core },
          signal: AbortSignal.timeout(1500)
        });
        if (!Array.isArray(data?.artworks) || !Array.isArray(data?.metadata) ||
            data.artworks.length !== data.metadata.length || data.artworks.length > originals.size ||
            new Set(data.artworks.map(row => row?.artwork_id)).size !== data.artworks.length) return;
        data.artworks.forEach((row, index) => {
          const original = originals.get(row?.artwork_id), metadata = data.metadata[index];
          if (!original || chainId(row.chain_id) !== CANONICAL_PUBLIC_CHAIN_ID ||
              row.metadata_uri !== original.metadata_uri || row.transaction_hash !== original.transaction_hash ||
              String(row.block_number) !== String(original.block_number) ||
              !metadata || typeof metadata !== 'object' || Array.isArray(metadata) || !Object.keys(metadata).length) return;
          indexed.set(original, metadata);
        });
      } catch { /* Optional enrichment must not make older deployments unavailable. */ }
    }));
  }
  return Promise.all(artworks.map(artwork => indexed.get(artwork) ?? loadMetadataCached(artwork.metadata_uri)));
}

export function getMediaType(metadata = {}, mediaUrl = '') {
  const explicitTypes = [
    metadata.media_type,
    metadata.file_type,
    metadata.mime_type,
    metadata.properties?.media_type,
    metadata.properties?.mime_type
  ].map(value => normalizeText(value).toLowerCase()).filter(Boolean);
  const urls = [
    mediaUrl,
    metadata.animation_url,
    metadata.media_url,
    metadata.file_url,
    metadata.image,
    metadata.image_url,
    metadata.properties?.animation_url,
    metadata.properties?.media_url,
    metadata.properties?.image
  ].map(value => normalizeText(value).toLowerCase()).filter(Boolean);

  if (explicitTypes.some(type => type.includes('video')) || urls.some(url => /\.(mp4|webm|mov)(\?|$)/.test(url))) return 'video';
  if (explicitTypes.some(type => type.includes('audio') || type.includes('music')) || urls.some(url => /\.(mp3|wav|ogg|aac|m4a)(\?|$)/.test(url))) return 'audio';
  if (explicitTypes.some(type => type.includes('gif')) || urls.some(url => /\.gif(\?|$)/.test(url))) return 'gif';
  if (explicitTypes.some(type => type.includes('image')) || metadata.image || metadata.image_url || metadata.properties?.image) return 'image';
  return 'unknown';
}

function getMediaTypeFromUrl(value = '') {
  const url = normalizeText(value).toLowerCase();
  if (/\.(mp4|webm|mov)(\?|$)/.test(url)) return 'video';
  if (/\.(mp3|wav|ogg|aac|m4a)(\?|$)/.test(url)) return 'audio';
  if (/\.gif(\?|$)/.test(url)) return 'gif';
  if (/\.(jpg|jpeg|png|webp|avif|svg)(\?|$)/.test(url)) return 'image';
  return 'unknown';
}

export function getMediaUrl(metadata = {}, mediaType = getMediaType(metadata)) {
  if (mediaType === 'video' || mediaType === 'audio') {
    const playbackCandidates = [
      metadata.animation_url,
      metadata.media_url,
      metadata.file_url,
      metadata.properties?.animation_url,
      metadata.properties?.media_url
    ].map(normalizeText).filter(Boolean);
    return playbackCandidates.find(url => getMediaTypeFromUrl(url) === mediaType) ||
      playbackCandidates.find(url => getMediaTypeFromUrl(url) === 'unknown') || '';
  }

  return normalizeText(
    metadata.image ||
    metadata.image_url ||
    metadata.file_url ||
    metadata.media_url ||
    metadata.properties?.image ||
    metadata.properties?.media_url ||
    metadata.animation_url ||
    metadata.properties?.animation_url
  );
}

export function getPosterUrl(metadata = {}, mediaUrl = '') {
  // The external wallet cover must not replace an available artwork poster or the video's own frame.
  return [metadata.image, metadata.image_url, metadata.poster_url, metadata.thumbnail_url,
    metadata.properties?.image, metadata.properties?.poster_url].map(normalizeText)
    .find(url => url && url !== mediaUrl && url !== MULTIMEDIA_NFT_COVER) || '';
}

function publishedCreatorValue(metadata) {
  const value = Array.isArray(metadata.attributes)
    ? metadata.attributes.find(entry => entry?.trait_type === 'Creator Value')?.value : null;
  let text = typeof value === 'string' ? value.trim() : '';
  // Early publications wrote numeric traits, including values expressed as 1e-7.
  if (typeof value === 'number' && Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER) {
    text = value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 18 });
    if (Number(text) !== value) return null;
  }
  return /^\d{1,60}(?:\.\d{1,18})?$/.test(text) ? text : null;
}

function getAIValueGuidance(metadata = {}) {
  const guidance = readAIValuation(metadata.ai_value_guidance) || readAIValuation(metadata.properties?.ai_value_guidance);
  if (!guidance) return null;

  const confidence = normalizeText(guidance.confidence).toLowerCase();
  return {
    estimated_value_min_eth: guidance.estimated_value_min_eth,
    estimated_value_max_eth: guidance.estimated_value_max_eth,
    suggested_start_price_eth: guidance.suggested_start_price_eth,
    confidence: ['low', 'medium', 'high'].includes(confidence) ? confidence : null,
    rationale: normalizeText(guidance.rationale).slice(0, 500),
    factors: Array.isArray(guidance.factors)
      ? guidance.factors.map(item => normalizeText(item).slice(0, 120)).filter(Boolean).slice(0, 6)
      : [],
    risk_flags: Array.isArray(guidance.risk_flags)
      ? guidance.risk_flags.map(item => normalizeText(item).slice(0, 120)).filter(Boolean).slice(0, 6)
      : [],
    used_media: Boolean(guidance.used_media),
    model: normalizeText(guidance.model).slice(0, 80) || null,
    guidance_only: true
  };
}

// When a projection table is missing (migration not applied yet), remember the
// 404 instead of re-issuing the failing query on every projection rebuild.
const MISSING_TABLE_RETRY_MS = 10 * 60 * 1000;
const missingTables = new Map();

function isMissingTableError(error) {
  const text = `${error?.message || ''} ${JSON.stringify(error?.details || {})}`;
  return /PGRST205|42P01|could not find the table|does not exist/i.test(text);
}

async function queryTable(table, query, warnings) {
  const missingUntil = missingTables.get(table);
  if (missingUntil) {
    if (Date.now() < missingUntil) {
      warnings.push({ table, code: 'TABLE_MISSING_SKIPPED' });
      return [];
    }
    missingTables.delete(table);
  }

  try {
    return await supabaseRest(`${table}?${query}`) || [];
  } catch (error) {
    if (isMissingTableError(error)) {
      missingTables.set(table, Date.now() + MISSING_TABLE_RETRY_MS);
    }
    warnings.push({ table, code: error.code || 'QUERY_FAILED' });
    return [];
  }
}

function countByChain(rows = []) {
  return rows.reduce((counts, row) => {
    const id = String(row.chain_id || 'unknown');
    counts[id] = (counts[id] || 0) + 1;
    return counts;
  }, {});
}

function normalizePublicMetrics(rows = []) {
  const row = rows.find(candidate => chainId(candidate.chain_id) === 84532);
  if (!row) return null;

  return {
    chain_id: 84532,
    artists_onboarded: toNumber(row.artists_onboarded),
    auctions_completed: toNumber(row.auctions_completed),
    unique_collectors: toNumber(row.unique_collectors),
    settled_volume_eth: weiToEth(row.settled_volume_wei),
    as_of_block: toNumber(row.last_updated_block) || null,
    updated_at: row.updated_at || null
  };
}

function latestAuctionByArtwork(auctions = []) {
  const map = new Map();
  for (const auction of auctions) {
    const key = keyFor(auction.chain_id, auction.artwork_id);
    const current = map.get(key);
    if (!current || BigInt(auction.auction_id) > BigInt(current.auction_id)) {
      map.set(key, auction);
    }
  }
  return map;
}

function compareProjectionOrder(left = {}, right = {}) {
  const leftBlock = toNumber(left.block_number);
  const rightBlock = toNumber(right.block_number);
  if (leftBlock !== rightBlock) return leftBlock - rightBlock;

  const leftLog = toNumber(left.log_index);
  const rightLog = toNumber(right.log_index);
  if (leftLog !== rightLog) return leftLog - rightLog;

  return timestampMs(left.indexed_at) - timestampMs(right.indexed_at);
}

function latestCompletedSettlementByArtwork(settlements = []) {
  const map = new Map();
  for (const settlement of settlements) {
    if (normalizeText(settlement.settlement_status).toLowerCase() !== 'completed') continue;

    const artworkId = protocolId(settlement.artwork_id);
    const winner = addressOrNull(settlement.winner);
    if (!artworkId || !winner) continue;

    const key = keyFor(chainId(settlement.chain_id), artworkId);
    const current = map.get(key);
    if (!current || compareProjectionOrder(settlement, current) > 0) {
      map.set(key, settlement);
    }
  }
  return map;
}

function resaleByToken(listings = []) {
  const map = new Map();
  for (const listing of listings) {
    map.set(keyFor(listing.chain_id, listing.token_id), listing);
  }
  return map;
}

function latestResaleByToken(resales = []) {
  const map = new Map();
  for (const resale of resales) {
    const tokenId = protocolId(resale.token_id);
    const buyer = addressOrNull(resale.buyer);
    if (!tokenId || !buyer) continue;

    const key = keyFor(chainId(resale.chain_id), tokenId);
    const current = map.get(key);
    if (!current || compareProjectionOrder(resale, current) > 0) {
      map.set(key, resale);
    }
  }
  return map;
}

function floorByArtwork(floors = []) {
  const map = new Map();
  for (const floor of floors) {
    const key = keyFor(floor.chain_id, floor.artwork_id);
    const current = map.get(key);
    if (!current || compareProjectionOrder(floor, current) > 0) {
      map.set(key, floor);
    }
  }
  return map;
}

function socialSignalsByArtwork(signals = []) {
  const map = new Map();
  const seen = new Set();

  for (const signal of signals) {
    const key = keyFor(signal.chain_id, signal.artwork_id);
    const signalType = normalizeText(signal.signal_type).toLowerCase();
    const wallet = normalizeText(signal.wallet_address).toLowerCase();
    const uniqueKey = `${key}:${wallet}:${signalType}`;

    if (!wallet || seen.has(uniqueKey)) continue;
    seen.add(uniqueKey);

    const counts = map.get(key) || { like: 0, would_buy: 0, watching: 0 };
    if (Object.prototype.hasOwnProperty.call(counts, signalType)) {
      counts[signalType] += 1;
    }
    map.set(key, counts);
  }
  return map;
}

function moderationVisibilityByArtwork(rows = []) {
  const map = new Map();
  for (const row of rows) {
    const artworkId = protocolId(row.artwork_id);
    if (!artworkId) continue;
    map.set(keyFor(chainId(row.chain_id), artworkId), row);
  }
  return map;
}

async function readPageVisibility(artworks) {
  const reads = [];
  try {
    if (artworks.some(row => !PUBLIC_CHAIN_IDS.includes(Number(row.chain_id)) ||
        !/^[1-9]\d{0,77}$/.test(String(row.artwork_id)))) throw Error('Invalid artwork identity');
    for (const chain of PUBLIC_CHAIN_IDS) {
      const ids = [...new Set(artworks.filter(row => Number(row.chain_id) === chain).map(row => String(row.artwork_id)))];
      for (let offset = 0; offset < ids.length; offset += 40) {
        const batch = ids.slice(offset, offset + 40);
        const filter = batch.length === 1 ? 'eq.' + batch[0] : 'in.(' + batch.join(',') + ')';
        reads.push(supabaseRest('artwork_moderation_visibility?select=chain_id,artwork_id::text,hidden' +
          `&chain_id=eq.${chain}&artwork_id=${filter}&limit=${batch.length}`).then(rows => {
          if (!Array.isArray(rows) || rows.length > batch.length ||
              rows.some(row => !row || ![chain, String(chain)].includes(row.chain_id) ||
                !batch.includes(row.artwork_id) || typeof row.hidden !== 'boolean') ||
              new Set(rows.map(row => row.artwork_id)).size !== rows.length) throw Error('Invalid visibility');
          return rows;
        }));
      }
    }
    return (await Promise.all(reads)).flat();
  } catch {
    throw Object.assign(new Error('Artwork visibility is temporarily unavailable. Please retry.'), {
      code: 'ARTWORKS_UNAVAILABLE', statusCode: 503
    });
  }
}

// Mirrors the client-side ArtSoulProfileDisplay rule: auto-generated
// "User1a2b"-style usernames are not public nicknames, so cards fall back
// to the shortened wallet address.
const GENERATED_PROFILE_USERNAME = /^User[0-9a-fA-F]{4,6}$/;

// Lists need creator nicknames only; exact reads batch all displayed ownership
// roles with public avatars. A failed read must remain distinguishable from a
// confirmed missing profile so clients can retry rather than cache absence.
async function publicIdentitiesByAddress(wallets = [], warnings, { includeAvatar = false } = {}) {
  const addresses = [...new Set(
    wallets
      .map(wallet => normalizeText(wallet).toLowerCase())
      .filter(address => address && address !== ZERO_ADDRESS)
  )];
  if (!addresses.length) return new Map();

  const profileWarnings = [];
  const reviewed = PUBLIC_PROFILE_SOURCE === 'reviewed_profile_content';
  const rows = await queryTable(
    PUBLIC_PROFILE_SOURCE,
    `select=wallet_address,username${includeAvatar ? ',avatar_url' : ''}${reviewed ? ',profile_content_hidden,profile_identity_verified' : ''}&wallet_address=in.(${addresses.map(encodeURIComponent).join(',')})&limit=${addresses.length}`,
    profileWarnings
  );
  warnings.push(...profileWarnings);
  if (profileWarnings.length) return null;

  const map = new Map(addresses.map(address => [address, null]));
  for (const row of rows) {
    const wallet = normalizeText(row.wallet_address).toLowerCase();
    const username = normalizeText(row.username);
    if (!map.has(wallet)) continue;
    map.set(wallet, {
      wallet_address: wallet,
      username: username && !GENERATED_PROFILE_USERNAME.test(username) ? username : null,
      ...(reviewed && username && !GENERATED_PROFILE_USERNAME.test(username) &&
        row.profile_identity_verified === true && row.profile_content_hidden === false ? {profile_identity_verified: true} : {}),
      avatar_url: includeAvatar ? normalizeText(row.avatar_url) || null : null
    });
  }
  return map;
}

function bidsByAuction(bids = []) {
  const map = new Map();

  for (const bid of bids) {
    const chain = chainId(bid.chain_id);
    const auctionId = protocolId(bid.auction_id);
    const bidder = addressOrNull(bid.bidder);
    if (!chain || !auctionId || !bidder) continue;

    const key = keyFor(chain, auctionId);
    const auctionBids = map.get(key) || [];
    auctionBids.push({
      auction_id: auctionId,
      artwork_id: protocolId(bid.artwork_id),
      bidder,
      bid_amount: weiToEth(bid.bid_amount),
      bid_amount_wei: normalizeText(bid.bid_amount),
      block_number: toNumber(bid.block_number),
      log_index: toNumber(bid.log_index),
      transaction_hash: normalizeText(bid.transaction_hash),
      indexed_at: bid.indexed_at || null
    });
    map.set(key, auctionBids);
  }

  for (const auctionBids of map.values()) {
    auctionBids.sort((left, right) => compareProjectionOrder(right, left));
  }

  return map;
}

function ownershipProjection(artwork, maps) {
  const chain = chainId(artwork.chain_id);
  const artworkId = protocolId(artwork.artwork_id);
  const auction = maps.auctions.get(keyFor(chain, artworkId));
  const settlement = maps.settlements.get(keyFor(chain, artworkId));
  const tokenId = protocolId(artwork.token_id) || protocolId(settlement?.token_id) || protocolId(auction?.token_id);
  let resale = tokenId
    ? maps.resales.get(keyFor(chain, tokenId))
    : null;
  const latestResale = tokenId
    ? maps.resaleHistory.get(keyFor(chain, tokenId))
    : null;
  const proof = chain === CANONICAL_PUBLIC_CHAIN_ID ? maps.ownership?.rows.find(row => row.artwork_id === artworkId) : undefined;
  const qualified = chain === CANONICAL_PUBLIC_CHAIN_ID && Boolean(maps.ownership);
  const auctionWinnerAddress = qualified ? proof?.first_collector_address || null : addressOrNull(settlement?.winner);
  const currentOwnerAddress = qualified ? proof?.current_owner_address || null : Boolean(artwork.minted)
    ? (addressOrNull(latestResale?.buyer) || addressOrNull(resale?.seller) || auctionWinnerAddress)
    : null;
  // The verified reader also binds a current listing to this Core and owner.
  if (qualified) resale = proof?.verified && proof.active_listing ? { ...proof.active_listing, active: true } : null;
  const ownershipAddresses = [...new Set([
    artwork.creator,
    auctionWinnerAddress,
    currentOwnerAddress,
    auction?.status === 'settlement_pending' ? addressOrNull(auction.current_bidder) : null
  ].map(address => normalizeText(address).toLowerCase()).filter(address => address && address !== ZERO_ADDRESS))];
  return { chain, artworkId, auction, tokenId, resale, auctionWinnerAddress, currentOwnerAddress, ownershipAddresses,
    ownershipStatus: qualified ? (artwork.minted ? proof?.verified ? 'verified' : 'unavailable' : 'not_minted') : null };
}

function publicMetadataFields(artwork, metadata) {
  const artworkId = protocolId(artwork.artwork_id);
  const mediaType = getMediaType(metadata);
  const rawMediaUrl = getMediaUrl(metadata, mediaType);
  const mediaUrl = toHttpUri(rawMediaUrl) || rawMediaUrl;
  const rawPosterUrl = getPosterUrl(metadata, rawMediaUrl);
  const posterUrl = toHttpUri(rawPosterUrl) || rawPosterUrl;
  const guidance = getAIValueGuidance(metadata);
  const noGuidanceRecorded = Object.keys(metadata).length > 0 &&
    metadata.ai_value_guidance == null && metadata.properties?.ai_value_guidance == null;
  return {
    title: normalizeText(metadata.name || metadata.title) || `Artwork #${artworkId}`,
    description: normalizeText(metadata.description) || 'Protocol-backed ArtSoul testnet artwork.',
    media_url: mediaUrl,
    file_url: mediaUrl,
    animation_url: ['video', 'audio'].includes(mediaType) ? mediaUrl : null,
    image: posterUrl || (['image', 'gif'].includes(mediaType) ? mediaUrl : null),
    image_url: posterUrl || null,
    poster_url: posterUrl || null,
    media_type: mediaType,
    file_type: mediaType,
    ai_guidance: guidance,
    ai_guidance_status: guidance ? 'recorded' : noGuidanceRecorded ? 'not_recorded' : 'unavailable',
    published_creator_value: publishedCreatorValue(metadata)
  };
}

async function toPublicCard(artwork, maps, preloadedMetadata) {
  const { chain, artworkId, auction, tokenId, resale, auctionWinnerAddress, currentOwnerAddress, ownershipAddresses, ownershipStatus } = ownershipProjection(artwork, maps);
  const floor = maps.floors.get(keyFor(chain, artworkId));
  const signals = maps.socialSignals.get(keyFor(chain, artworkId)) || {
    like: 0,
    would_buy: 0,
    watching: 0
  };
  const moderation = maps.moderation.get(keyFor(chain, artworkId));
  const metadata = preloadedMetadata === undefined
    ? await loadMetadataCached(artwork.metadata_uri)
    : preloadedMetadata;
  const status = statusFromProjection(artwork, auction, resale);
  // The artwork row and the bounded history page are read independently.
  const canonicalFloor = toNumber(artwork.last_updated_block) > toNumber(floor?.block_number)
    ? weiToEth(artwork.canonical_floor, floor?.floor_price, auction?.final_price)
    : weiToEth(floor?.floor_price, artwork.canonical_floor, auction?.final_price);
  const currentBid = weiToEth(auction?.current_bid, auction?.winning_bid);
  const startPrice = weiToEth(auction?.start_price);
  const salePrice = resale?.active ? resale.price : 0;
  const creatorIdentity = maps.publicIdentities?.get(normalizeText(artwork.creator).toLowerCase());
  const frameKind = ownershipStatus === 'verified' && maps.artworkAuraKinds.get(artworkId);
  return {
    id: `v41:${chain}:${artworkId}`,
    source: 'v41_projection',
    chain_id: chain,
    network: chain === 11155111 ? 'sepolia' : 'baseSepolia',
    artwork_id: artworkId,
    blockchain_id: artworkId,
    auction_id: protocolId(auction?.auction_id) || protocolId(artwork.active_auction_id),
    token_id: tokenId,
    ...publicMetadataFields(artwork, metadata),
    creator: artwork.creator,
    creator_id: artwork.creator,
    creator_name: creatorIdentity?.username || null,
    ...(creatorIdentity?.profile_identity_verified === true ? {creator_identity_verified: true} : {}),
    ...(maps.includeOwnershipProfiles ? {
      creator_avatar_url: creatorIdentity?.avatar_url || null,
      ...(maps.publicIdentities ? {
        ownership_profiles: Object.fromEntries(ownershipAddresses.map(address => [address, maps.publicIdentities.get(address) ?? null]))
      } : {})
    } : {}),
    metadata_uri: artwork.metadata_uri,
    status,
    current_bid: currentBid,
    highest_bid: currentBid,
    creator_value: startPrice === '0' ? canonicalFloor : startPrice,
    start_price: startPrice,
    sale_price: weiToEth(salePrice),
    resale_seller: addressOrNull(resale?.seller),
    resale_updated_block: Number(resale?.last_updated_block || resale?.block_number || 0),
    canonical_floor: canonicalFloor,
    floor_price: canonicalFloor,
    minted: Boolean(artwork.minted),
    ...(artwork.minted && maps.settlements.get(keyFor(chain, artworkId))?.transaction_hash ?
      {mint_transaction_hash: maps.settlements.get(keyFor(chain, artworkId)).transaction_hash} : {}),
    active_auction_id: protocolId(artwork.active_auction_id),
    auction_end_time: auction?.end_time || null,
    auction_original_end_time: auction?.original_end_time || null,
    auction_updated_block: toNumber(auction?.last_updated_block),
    settlement_deadline: timestampSeconds(auction?.settlement_deadline),
    current_bidder: auction?.current_bidder || ZERO_ADDRESS,
    winner: auction?.winner || null,
    auction_winner_address: auctionWinnerAddress,
    current_owner_address: currentOwnerAddress,
    ...(ownershipStatus ? { ownership_status: ownershipStatus } : {}),
    ...(frameKind ? {
      aura_kind: frameKind,
      ...(frameKind.startsWith('artist_') ? { artist_frame_verified:true } : {}),
      ...(frameKind === 'founder' ? { founder_origin_verified:true } : {}),
      ...(maps.auraBorderEnabled ? { aura_border_text: true } : {})
    } : {}),
    vote_count: signals.like,
    like_count: signals.like,
    would_buy_count: signals.would_buy,
    watching_count: signals.watching,
    created_at: artwork.indexed_at,
    updated_at: artwork.last_updated_at,
    block_number: artwork.block_number,
    registration_log_index: artwork.log_index,
    transaction_hash: artwork.transaction_hash,
    moderation_hidden: moderation?.hidden === true
  };
}

function filterCards(cards, query) {
  const id = validateArtworkId(query.id);
  const view = normalizeText(query.view).toLowerCase();
  let result = cards;

  if (id) {
    // A short public URL carries only the artwork number, so widen it to the
    // composite the cards are keyed by before comparing.
    const compositeId = /^\d{1,78}$/.test(id) ? `v41:${CANONICAL_PUBLIC_CHAIN_ID}:${id}` : id;
    result = result.filter(card =>
      card.id === compositeId || `${card.chain_id}:${card.artwork_id}` === compositeId
    );
  }

  if (query.chain_id) {
    const chain = chainId(query.chain_id);
    result = result.filter(card => card.chain_id === chain);
  }

  if (query.artwork_id) {
    const artworkId = protocolId(query.artwork_id);
    result = result.filter(card => card.artwork_id === artworkId);
  }

  if (query.creator || query.creator_id) {
    const creator = normalizeText(query.creator || query.creator_id).toLowerCase();
    result = result.filter(card => normalizeText(card.creator || card.creator_id).toLowerCase() === creator);
  }

  if (query.owner) {
    const owner = normalizeText(query.owner).toLowerCase();
    result = result.filter(card => normalizeText(card.current_owner_address).toLowerCase() === owner);
  }

  if (view === 'auctions') {
    result = result.filter(card => card.status === 'auction');
  } else if (view === 'marketplace') {
    result = result.filter(card =>
      card.status === 'for_sale' &&
      card.minted === true &&
      toNumber(card.sale_price) > 0
    );
  } else if (view === 'collections') {
    result = [];
  }

  const limit = Math.min(Math.max(toNumber(query.limit) || 100, 1), 200);
  return result.slice(0, limit);
}

function parseDirectLookup(query = {}) {
  if (Object.hasOwn(query, 'core_address') || Object.hasOwn(query, 'nft_address')) {
    const core = typeof query.core_address === 'string' && normalizeWallet(query.core_address);
    const nft = typeof query.nft_address === 'string' && normalizeWallet(query.nft_address);
    const id = query.artwork_id;
    if (!core || !nft || core === nft || core === ZERO_ADDRESS || nft === ZERO_ADDRESS ||
        ![84532, '84532'].includes(query.chain_id) || (typeof id !== 'string' && !Number.isSafeInteger(id)) ||
        !/^[1-9][0-9]{0,77}$/.test(id) || BigInt(id) >= 2n ** 256n ||
        (query.id !== undefined && query.id !== `v41:84532:${id}` && query.id !== String(id))) {
      throw Object.assign(new Error('Provide the chain, artwork number and both contract addresses.'), {
        statusCode: 400, code: 'INVALID_ARTWORK_LOOKUP'
      });
    }
    return { chain: CANONICAL_PUBLIC_CHAIN_ID, artworkId: String(id), core, nft };
  }
  const rawId = validateArtworkId(query.id) || '';
  const compositeMatch = rawId.match(/^v41:(84532|11155111):(\d{1,78})$/);
  if (compositeMatch) {
    return { chain: Number(compositeMatch[1]), artworkId: compositeMatch[2] };
  }

  // Short public URLs (/artwork/27) carry only the artwork number. A bare id
  // always means the product chain; legacy Ethereum Sepolia rows keep the
  // explicit composite so nothing here is ambiguous.
  if (/^\d{1,78}$/.test(rawId)) {
    return { chain: CANONICAL_PUBLIC_CHAIN_ID, artworkId: rawId };
  }

  const chain = chainId(query.chain_id);
  const artworkId = protocolId(query.artwork_id);
  if (PUBLIC_CHAIN_IDS.includes(chain) && /^\d{1,78}$/.test(artworkId)) {
    return { chain, artworkId };
  }

  return null;
}

async function projectTableData(tableData, warnings, publicMetrics = null, preload = {}) {
  let futureMutableProjection = false;
  if (preload.ownershipBoundary) {
    const end = BigInt(preload.ownershipBoundary.indexed_through);
    const unavailable = () => Object.assign(new Error('Artwork history is still updating. Please retry.'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
    // Individual Core events commit before the complete range checkpoint. Do
    // not combine a future mutable projection with an older NFT boundary.
    for (const name of ['v41_artworks', 'v41_auctions', 'v41_resale_listings', 'v41_bids', 'v41_settlements', 'v41_resale_history', 'v41_floor_history']) {
      const mutable = ['v41_artworks', 'v41_auctions', 'v41_resale_listings'].includes(name);
      tableData[name] = tableData[name].filter(row => {
        if (Number(row.chain_id) !== CANONICAL_PUBLIC_CHAIN_ID) return true;
        const value = row[mutable ? 'last_updated_block' : 'block_number'];
        if (!/^(0|[1-9][0-9]*)$/.test(String(value)) || (typeof value === 'number' && !Number.isSafeInteger(value))) throw unavailable();
        if (BigInt(value) <= end) return true;
        if (mutable) futureMutableProjection = true;
        return mutable;
      });
    }
  }
  const ownership = preload.legacyOnly ? null : await readNftOwnership(tableData.v41_artworks, preload.ownershipBoundary);
  if (futureMutableProjection) {
    await recheckNftOwnershipBoundary(preload.ownershipBoundary);
    throw Object.assign(new Error('Artwork history is still updating. Please retry.'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
  }
  // Creator names and immutable metadata are independent reads. Starting them
  // together removes one serial network round trip from a cold projection.
  let [publicIdentities, metadataRows, artworkAuraKinds] = await Promise.all([
    preload.publicIdentities ?? publicIdentitiesByAddress(tableData.v41_artworks.map(artwork => artwork.creator), warnings),
    preload.deferMetadata ? tableData.v41_artworks.map(() => ({})) : preload.metadataRows ?? Promise.all(
      tableData.v41_artworks.map(artwork => loadMetadataCached(artwork.metadata_uri))
    ),
    readArtworkAuraKinds(tableData.v41_artworks, ownership)
  ]);
  const maps = {
    ownership,
    artworkAuraKinds,
    // Appearance is optional. An empty collection of verified frames needs no settings read.
    auraBorderEnabled: artworkAuraKinds.size > 0 && await readAuraBorderSetting().then(setting => setting.enabled, () => false),
    publicIdentities,
    includeOwnershipProfiles: preload.includeOwnershipProfiles === true,
    auctions: latestAuctionByArtwork(tableData.v41_auctions),
    settlements: latestCompletedSettlementByArtwork(tableData.v41_settlements),
    resales: resaleByToken(tableData.v41_resale_listings),
    resaleHistory: latestResaleByToken(tableData.v41_resale_history),
    floors: floorByArtwork(tableData.v41_floor_history),
    socialSignals: preload.socialSignals ?? socialSignalsByArtwork(tableData.artwork_social_signals),
    moderation: moderationVisibilityByArtwork(tableData.artwork_moderation_visibility),
    bids: bidsByAuction(tableData.v41_bids)
  };
  if (ownership && maps.includeOwnershipProfiles) {
    publicIdentities = await publicIdentitiesByAddress(tableData.v41_artworks.flatMap(artwork => ownershipProjection(artwork, maps).ownershipAddresses), warnings, { includeAvatar: true });
    maps.publicIdentities = publicIdentities;
  }

  const cards = await Promise.all(
    tableData.v41_artworks.map((artwork, index) => toPublicCard(artwork, maps, metadataRows[index]))
  );
  const diagnostics = TABLES.reduce((acc, table) => {
    acc[table] = {
      rowsByChain: countByChain(tableData[table] || []),
      sampledRows: (tableData[table] || []).length
    };
    return acc;
  }, {});

  // The consuming entry point rechecks after its final asynchronous read.
  // Repeating the full proof here adds a database batch per 20 artworks without
  // protecting the later visibility, staff-access or response boundary.
  return { cards, bids: maps.bids, diagnostics, warnings, publicMetrics, ownership,
    deferredMetadata: preload.deferMetadata ? new Map() : null };
}

async function buildDirectProjectionSnapshot({ chain, artworkId }, initialBoundary) {
  const ownershipBoundary = chain === CANONICAL_PUBLIC_CHAIN_ID
    ? initialBoundary === undefined ? await readNftOwnershipBoundary() : initialBoundary : null;
  const warnings = [];
  const chainFilter = `eq.${chain}`;
  const artworkFilter = `eq.${artworkId}`;
  const v41ArtworksPromise = queryTable(
    'v41_artworks',
    'select=chain_id,artwork_id::text,creator,metadata_uri,minted,token_id::text,canonical_floor::text,active_auction_id::text,block_number,last_updated_block,transaction_hash,log_index,indexed_at,last_updated_at' +
      `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&limit=1`,
    warnings
  );
  const v41AuctionsPromise = queryTable(
      'v41_auctions',
      'select=chain_id,auction_id::text,artwork_id::text,status,start_price::text,original_end_time,end_time,current_bid::text,current_bidder,winner,winning_bid::text,settlement_deadline,final_price::text,token_id::text,block_number,last_updated_block' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&order=last_updated_block.desc&limit=100`,
      warnings
    );
  const v41BidsPromise = queryTable(
      'v41_bids',
      'select=chain_id,auction_id::text,artwork_id::text,bidder,bid_amount::text,block_number,log_index,transaction_hash,indexed_at' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&order=block_number.desc,log_index.desc&limit=100`,
      warnings
    );
  const v41SettlementsPromise = queryTable(
      'v41_settlements',
      'select=chain_id,artwork_id::text,settlement_status,winner,token_id::text,transaction_hash,block_number,log_index,indexed_at' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&order=block_number.desc,log_index.desc&limit=100`,
      warnings
    );
  const v41FloorHistoryPromise = queryTable(
      'v41_floor_history',
      'select=chain_id,artwork_id::text,floor_price::text,block_number,log_index' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&order=block_number.desc,log_index.desc&limit=1`,
      warnings
    );
  const artworkSocialSignalsPromise = queryTable(
      'artwork_social_signals',
      'select=chain_id,artwork_id::text,wallet_address,signal_type' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&limit=5000`,
      warnings
    );
  const artworkModerationVisibilityPromise = readPageVisibility([{ chain_id: chain, artwork_id: artworkId }]);
  // The projection awaits this together with the independent lifecycle reads below.
  artworkModerationVisibilityPromise.catch(() => {});

  // Only resale tables depend on token_id. Everything else above begins with
  // the request instead of waiting for the artwork row to return first.
  const v41Artworks = await v41ArtworksPromise;
  let tokenId = protocolId(v41Artworks[0]?.token_id);
  if (!tokenId && v41Artworks[0]?.minted && !ownershipBoundary) {
    // An older registration can lack the token ID recorded at settlement.
    // Match the feed's token selection before looking up this work's resale.
    const [auctions, settlements] = await Promise.all([v41AuctionsPromise, v41SettlementsPromise]);
    const key = keyFor(chain, artworkId);
    tokenId = protocolId(latestCompletedSettlementByArtwork(settlements).get(key)?.token_id) ||
      protocolId(latestAuctionByArtwork(auctions).get(key)?.token_id);
  }
  const preload = {
    ownershipBoundary,
    legacyOnly: chain !== CANONICAL_PUBLIC_CHAIN_ID,
    includeOwnershipProfiles: true,
    metadataRows: Promise.all(
      v41Artworks.map(artwork => loadMetadataCached(artwork.metadata_uri))
    )
  };
  const v41ResaleListingsPromise =
    tokenId
      ? queryTable(
          'v41_resale_listings',
          `select=chain_id,token_id::text,active,price::text,seller,last_updated_block&chain_id=${chainFilter}&token_id=eq.${tokenId}&limit=1`,
          warnings
        )
      : Promise.resolve([]);
  const v41ResaleHistoryPromise =
    tokenId
      ? queryTable(
          'v41_resale_history',
          'select=chain_id,token_id::text,buyer,seller,block_number,log_index,indexed_at' +
            `&chain_id=${chainFilter}&token_id=eq.${tokenId}&order=block_number.desc,log_index.desc&limit=1`,
          warnings
        )
      : Promise.resolve([]);

  // Ownership reads can finish while bids, signals and metadata are still in
  // flight. Use the same role projection as the response, including the
  // pending highest bidder without assigning an unearned First Collector.
  if (!ownershipBoundary) preload.publicIdentities = Promise.all([
    v41AuctionsPromise, v41SettlementsPromise, v41ResaleListingsPromise, v41ResaleHistoryPromise
  ]).then(([auctions, settlements, listings, history]) => {
    const ownershipMaps = {
      auctions: latestAuctionByArtwork(auctions),
      settlements: latestCompletedSettlementByArtwork(settlements),
      resales: resaleByToken(listings),
      resaleHistory: latestResaleByToken(history)
    };
    const addresses = v41Artworks.flatMap(artwork => ownershipProjection(artwork, ownershipMaps).ownershipAddresses);
    return publicIdentitiesByAddress(addresses, warnings, { includeAvatar: true });
  });

  const [
    v41Auctions,
    v41Bids,
    v41Settlements,
    v41ResaleListings,
    v41ResaleHistory,
    v41FloorHistory,
    artworkSocialSignals,
    artworkModerationVisibility
  ] = await Promise.all([
    v41AuctionsPromise,
    v41BidsPromise,
    v41SettlementsPromise,
    v41ResaleListingsPromise,
    v41ResaleHistoryPromise,
    v41FloorHistoryPromise,
    artworkSocialSignalsPromise,
    artworkModerationVisibilityPromise
  ]);

  return projectTableData({
    v41_artworks: v41Artworks,
    v41_auctions: v41Auctions,
    v41_bids: v41Bids,
    v41_settlements: v41Settlements,
    v41_resale_listings: v41ResaleListings,
    v41_resale_history: v41ResaleHistory,
    v41_floor_history: v41FloorHistory,
    v41_trust_signals: [],
    artwork_social_signals: artworkSocialSignals,
    artwork_moderation_visibility: artworkModerationVisibility
  }, warnings, null, preload);
}

// A creator feed must not inherit the global latest-200 sample. This path is
// deliberately read-only and uses the existing chain-scoped deployment.
const CREATOR_ARTWORK_COLUMNS = 'chain_id,artwork_id::text,creator,metadata_uri,minted,token_id::text,canonical_floor::text,active_auction_id::text,block_number,last_updated_block,transaction_hash,log_index,indexed_at,last_updated_at';
const CREATOR_SCOPE_BATCH = 40;
const CREATOR_HISTORY_CAP = 1000;
const creatorUnavailable = () => Object.assign(new Error('The creator catalogue is temporarily unavailable. Please retry.'), {code:'ARTWORKS_UNAVAILABLE',statusCode:503});
const invalidCreatorScope = () => Object.assign(new Error('Invalid creator catalogue request.'), {code:'INVALID_ARTWORK_LOOKUP',statusCode:400});
const creatorUint = value => typeof value === 'string' && /^[1-9][0-9]{0,77}$/.test(value) && BigInt(value) < 2n ** 256n;

function creatorCoordinates(row) {
  const block = row?.last_updated_block, chain = Number(row?.chain_id), id = row?.artwork_id;
  if ((typeof block !== 'number' && typeof block !== 'string') || !/^(0|[1-9][0-9]*)$/.test(String(block)) ||
      !Number.isSafeInteger(Number(block)) || Number(block) < 0 || !PUBLIC_CHAIN_IDS.includes(chain) || !creatorUint(id)) throw creatorUnavailable();
  return {block:Number(block),chain,id};
}
function creatorOrder(a,b) {
  return b.block-a.block || a.chain-b.chain || (BigInt(a.id)<BigInt(b.id)?-1:BigInt(a.id)>BigInt(b.id)?1:0);
}
function parseCreatorScope(query) {
  if (query.id || query.artwork_id || (!query.creator && !query.creator_id && query.creator_cursor === undefined)) return null;
  const raw=query.creator || query.creator_id;
  if (typeof raw !== 'string' || !/^0x[0-9a-f]{40}$/i.test(raw) || (query.creator && query.creator_id && String(query.creator).toLowerCase() !== String(query.creator_id).toLowerCase())) throw invalidCreatorScope();
  const creator=raw.toLowerCase();
  const chains=query.chain_id === undefined || query.chain_id === '' ? PUBLIC_CHAIN_IDS : [Number(query.chain_id)];
  if (chains.some(chain=>!PUBLIC_CHAIN_IDS.includes(chain))) throw invalidCreatorScope();
  const limit=Math.trunc(Math.min(Math.max(toNumber(query.limit)||100,1),200));
  let cursor=null;
  if (query.creator_cursor !== undefined) {
    if (typeof query.creator_cursor !== 'string') throw invalidCreatorScope();
    const m=/^(0|[1-9][0-9]{0,15}):(84532|11155111):([1-9][0-9]{0,77})$/.exec(query.creator_cursor);
    if (!m || !Number.isSafeInteger(Number(m[1])) || !chains.includes(Number(m[2])) || !creatorUint(m[3])) throw invalidCreatorScope();
    cursor={block:Number(m[1]),chain:Number(m[2]),id:m[3]};
  }
  return {creator,chains,limit,cursor};
}

// Require the real PostgREST response range. A capped provider page, corrupt
// envelope or partial query must not become a definitive empty catalogue.
async function readCreatorRange(path, limit, offset=0) {
  try {
    const result=await supabaseRest(`${path}&limit=${limit}&offset=${offset}`, {headers:{Prefer:'count=exact'},includeContentRange:true,signal:AbortSignal.timeout(5000)});
    const rows=result?.data, range=result?.contentRange;
    if (!Array.isArray(rows) || rows.length>limit || typeof range!=='string') throw creatorUnavailable();
    const m=/^(?:(\d+)-(\d+)|(\*))\/(\d+)$/.exec(range);
    if (!m) throw creatorUnavailable();
    const total=Number(m[4]);
    if (!Number.isSafeInteger(total) || total<0) throw creatorUnavailable();
    if (rows.length ? (m[3] || Number(m[1])!==offset || Number(m[2])!==offset+rows.length-1 || total<offset+rows.length) : (!m[3] || total>offset)) throw creatorUnavailable();
    return {rows,total};
  } catch { throw creatorUnavailable(); }
}

async function readCompleteCreatorRows(path, chain, key, ids, cap=CREATOR_HISTORY_CAP) {
  const accepted=new Set(ids), rows=[];
  let total=null, pages=0;
  const identities=new Set();
  const orderFields=/&order=([^&]+)/.exec(path)?.[1].split(',').map(term=>term.split('.')[0]) || [];
  if(!orderFields.length) throw creatorUnavailable();
  do {
    if(++pages>10) throw creatorUnavailable();
    const page=await readCreatorRange(path,Math.min(200,cap-rows.length),rows.length);
    if (page.total>cap || (total!==null && total!==page.total) || page.rows.some(row=>!row || Number(row.chain_id)!==chain || typeof row[key]!=='string' || !accepted.has(row[key]))) throw creatorUnavailable();
    total=page.total;
    for(const row of page.rows) {
      const identity=JSON.stringify(orderFields.map(field=>String(row[field]??'')));
      if(identities.has(identity)) throw creatorUnavailable();
      identities.add(identity);
    }
    rows.push(...page.rows);
    if (!page.rows.length && rows.length!==total) throw creatorUnavailable();
  } while(rows.length<total);
  return rows;
}
function creatorGroups(artworks) {
  const groups=[];
  for(const chain of PUBLIC_CHAIN_IDS) {
    const rows=artworks.filter(row=>Number(row.chain_id)===chain);
    for(let i=0;i<rows.length;i+=CREATOR_SCOPE_BATCH) groups.push({chain,rows:rows.slice(i,i+CREATOR_SCOPE_BATCH)});
  }
  return groups;
}
async function readCreatorVisibility(artworks) {
  const rows=[];
  for(const group of creatorGroups(artworks)) {
    const ids=group.rows.map(row=>String(row.artwork_id));
    const decisions=await readCompleteCreatorRows('artwork_moderation_visibility?select=chain_id,artwork_id::text,hidden'+`&chain_id=eq.${group.chain}&artwork_id=in.(${ids.join(',')})&order=artwork_id.asc`,group.chain,'artwork_id',ids,ids.length);
    if(decisions.some(row=>typeof row.hidden!=='boolean') || new Set(decisions.map(row=>String(row.artwork_id))).size!==decisions.length) throw creatorUnavailable();
    rows.push(...decisions);
  }
  return rows;
}

async function buildCreatorProjectionSnapshot(scope) {
  const ownershipBoundary=await readNftOwnershipBoundary(), warnings=[];
  const {creator,chains,limit,cursor}=scope;
  let path=`v41_artworks?select=${CREATOR_ARTWORK_COLUMNS}&creator=ilike.${creator}&chain_id=in.(${chains.join(',')})&order=last_updated_block.desc,chain_id.asc,artwork_id.asc`;
  if(cursor) path+=`&or=(last_updated_block.lt.${cursor.block},and(last_updated_block.eq.${cursor.block},chain_id.gt.${cursor.chain}),and(last_updated_block.eq.${cursor.block},chain_id.eq.${cursor.chain},artwork_id.gt.${cursor.id}))`;
  const page=await readCreatorRange(path,limit);
  const coordinates=page.rows.map(creatorCoordinates);
  if(page.rows.some((row,i)=>typeof row.creator!=='string'||row.creator.toLowerCase()!==creator||!chains.includes(coordinates[i].chain)|| (cursor&&creatorOrder(cursor,coordinates[i])>=0)|| (i>0&&creatorOrder(coordinates[i-1],coordinates[i])>=0)) || new Set(coordinates.map(row=>`${row.chain}:${row.id}`)).size!==coordinates.length) throw creatorUnavailable();
  const tableData=Object.fromEntries(TABLES.map(table=>[table,[]]));
  tableData.v41_artworks=page.rows;
  // Scoped lifecycle reads are bounded by 40 artworks and 1000 rows per table.
  // Do not guess missing ownership or latest prices from a truncated history.
  for(const group of creatorGroups(page.rows)) {
    const {chain,rows}=group, ids=rows.map(row=>row.artwork_id);
    const byArtwork=`&chain_id=eq.${chain}&artwork_id=in.(${ids.join(',')})`;
    const read=(table,columns,order)=>readCompleteCreatorRows(`${table}?select=${columns}${byArtwork}&order=${order}`,chain,'artwork_id',ids);
    const [auctions,settlements,floors,signals]=await Promise.all([
      read('v41_auctions','chain_id,auction_id::text,artwork_id::text,status,start_price::text,original_end_time,end_time,current_bid::text,current_bidder,winner,winning_bid::text,settlement_deadline,final_price::text,token_id::text,block_number,last_updated_block','auction_id.asc'),
      read('v41_settlements','chain_id,auction_id::text,artwork_id::text,settlement_status,winner,token_id::text,transaction_hash,block_number,log_index,indexed_at','auction_id.asc'),
      read('v41_floor_history','chain_id,artwork_id::text,floor_price::text,block_number,log_index,transaction_hash','block_number.asc,log_index.asc,transaction_hash.asc'),
      read('artwork_social_signals','chain_id,artwork_id::text,wallet_address,signal_type','artwork_id.asc,wallet_address.asc,signal_type.asc')
    ]);
    tableData.v41_auctions.push(...auctions);tableData.v41_settlements.push(...settlements);tableData.v41_floor_history.push(...floors);tableData.artwork_social_signals.push(...signals);
    const a=latestAuctionByArtwork(auctions),s=latestCompletedSettlementByArtwork(settlements);
    const tokens=[...new Set(rows.map(row=>protocolId(row.token_id)||protocolId(s.get(keyFor(chain,row.artwork_id))?.token_id)||protocolId(a.get(keyFor(chain,row.artwork_id))?.token_id)).filter(Boolean))];
    if(tokens.some(token=>!creatorUint(token))) throw creatorUnavailable();
    if(tokens.length) {
      const filter=`&chain_id=eq.${chain}&token_id=in.(${tokens.join(',')})`;
      const [listings,history]=await Promise.all([
        readCompleteCreatorRows('v41_resale_listings?select=chain_id,token_id::text,active,price::text,seller,last_updated_block'+filter+'&order=token_id.asc',chain,'token_id',tokens,tokens.length),
        readCompleteCreatorRows('v41_resale_history?select=chain_id,token_id::text,buyer,seller,block_number,log_index,indexed_at,transaction_hash'+filter+'&order=block_number.asc,log_index.asc,transaction_hash.asc',chain,'token_id',tokens)
      ]);
      tableData.v41_resale_listings.push(...listings);tableData.v41_resale_history.push(...history);
    }
  }
  tableData.artwork_moderation_visibility=await readCreatorVisibility(page.rows);
  const metrics=await queryTable('v41_public_metrics','select=chain_id,artists_onboarded,auctions_completed,unique_collectors,settled_volume_wei::text,last_updated_block,updated_at&chain_id=eq.84532&limit=1',warnings);
  const snapshot=await projectTableData(tableData,warnings,normalizePublicMetrics(metrics),{ownershipBoundary,deferMetadata:true});
  const last=coordinates.at(-1), more=page.total>page.rows.length;
  snapshot.creatorPage={has_more:more,next_cursor:more&&last?`${last.block}:${last.chain}:${last.id}`:null};
  return snapshot;
}

async function buildProjectionSnapshot() {
  const ownershipBoundary = await readNftOwnershipBoundary();
  const warnings = [];
  const chainFilter = `in.(${PUBLIC_CHAIN_IDS.join(',')})`;
  const artworksPromise = queryTable(
    'v41_artworks',
    'select=chain_id,artwork_id::text,creator,metadata_uri,minted,token_id::text,canonical_floor::text,active_auction_id::text,block_number,last_updated_block,transaction_hash,log_index,indexed_at,last_updated_at' +
      `&chain_id=${chainFilter}&order=last_updated_block.desc&limit=200`,
    warnings
  );
  // Do not hydrate media before lifecycle, visibility and response selection.
  // The cheap snapshot is reusable across different list filters and limits.
  const preload = {
    ownershipBoundary,
    deferMetadata: true,
    publicIdentities: artworksPromise.then(rows => publicIdentitiesByAddress(rows.map(artwork => artwork.creator), warnings))
  };
  // Consume possible early rejection while the lifecycle queries are pending.
  preload.publicIdentities.catch(() => {});
  const [
    v41Artworks,
    v41Auctions,
    v41Bids,
    v41Settlements,
    v41ResaleListings,
    v41ResaleHistory,
    v41FloorHistory,
    v41TrustSignals,
    artworkSocialSignals,
    artworkModerationVisibility,
    publicMetricRows
  ] = await Promise.all([
    artworksPromise,
    queryTable(
      'v41_auctions',
      'select=chain_id,auction_id::text,artwork_id::text,status,start_price::text,original_end_time,end_time,current_bid::text,current_bidder,winner,winning_bid::text,settlement_deadline,final_price::text,token_id::text,block_number,last_updated_block' +
        `&chain_id=${chainFilter}&order=last_updated_block.desc&limit=200`,
      warnings
    ),
    queryTable(
      'v41_bids',
      `select=chain_id,auction_id::text,artwork_id::text,bidder,bid_amount::text,block_number,log_index,transaction_hash,indexed_at&chain_id=${chainFilter}&limit=1000`,
      warnings
    ),
    queryTable(
      'v41_settlements',
      `select=chain_id,artwork_id::text,settlement_status,winner,token_id::text,transaction_hash,block_number,log_index,indexed_at&chain_id=${chainFilter}&limit=200`,
      warnings
    ),
    queryTable(
      'v41_resale_listings',
      `select=chain_id,token_id::text,active,price::text,seller,last_updated_block&chain_id=${chainFilter}&limit=200`,
      warnings
    ),
    queryTable(
      'v41_resale_history',
      `select=chain_id,token_id::text,buyer,seller,block_number,log_index,indexed_at&chain_id=${chainFilter}&limit=1000`,
      warnings
    ),
    queryTable(
      'v41_floor_history',
      `select=chain_id,artwork_id::text,floor_price::text,block_number,log_index&chain_id=${chainFilter}&order=block_number.desc,log_index.desc&limit=200`,
      warnings
    ),
    queryTable('v41_trust_signals', `select=chain_id&chain_id=${chainFilter}&limit=1000`, warnings),
    queryTable(
      'artwork_social_signals',
      `select=chain_id,artwork_id::text,wallet_address,signal_type&chain_id=${chainFilter}&limit=5000`,
      warnings
    ),
    artworksPromise.then(readPageVisibility),
    queryTable(
      'v41_public_metrics',
      'select=chain_id,artists_onboarded,auctions_completed,unique_collectors,settled_volume_wei::text,last_updated_block,updated_at' +
        '&chain_id=eq.84532&limit=1',
      warnings
    )
  ]);
  const tableData = {
    v41_artworks: v41Artworks,
    v41_auctions: v41Auctions,
    v41_bids: v41Bids,
    v41_settlements: v41Settlements,
    v41_resale_listings: v41ResaleListings,
    v41_resale_history: v41ResaleHistory,
    v41_floor_history: v41FloorHistory,
    v41_trust_signals: v41TrustSignals,
    artwork_social_signals: artworkSocialSignals,
    artwork_moderation_visibility: artworkModerationVisibility
  };

  return projectTableData(tableData, warnings, normalizePublicMetrics(publicMetricRows), preload);
}

// A moderation decision can change either visibility or a public identity during the cache lifetime.
async function refreshCachedPublicFields(snapshotPromise, includeAvatar = false) {
  const snapshot = await snapshotPromise;
  const warnings = snapshot.warnings.filter(warning => warning.table !== PUBLIC_PROFILE_SOURCE);
  const roles = snapshot.cards.map(card => [...new Set([
    card.creator,
    ...(includeAvatar ? [card.auction_winner_address, card.current_owner_address,
      card.status === 'settlement_pending' ? card.current_bidder : null] : [])
  ].map(address => normalizeText(address).toLowerCase()).filter(address => address && address !== ZERO_ADDRESS))]);
  const [identities, visibilityRows] = await Promise.all([
    publicIdentitiesByAddress(roles.flat(), warnings, { includeAvatar }), readPageVisibility(snapshot.cards)
  ]);
  const visibility = moderationVisibilityByArtwork(visibilityRows);
  const cards = snapshot.cards.map((card, index) => {
    const creator = identities?.get(normalizeText(card.creator).toLowerCase());
    // Drop old identities even if the current public projection is unavailable.
    // Never use a cached/unmasked name or avatar as a failure fallback.
    const { ownership_profiles, creator_identity_verified, ...publicCard } = card;
    return {
      ...publicCard,
      moderation_hidden: visibility.get(keyFor(card.chain_id, card.artwork_id))?.hidden === true,
      creator_name: creator?.username || null,
      ...(creator?.profile_identity_verified === true ? {creator_identity_verified: true} : {}),
      ...(includeAvatar ? {
        creator_avatar_url: creator?.avatar_url || null,
        ...(identities ? { ownership_profiles: Object.fromEntries(roles[index].map(address => [address, identities.get(address) ?? null])) } : {})
      } : {})
    };
  });
  return { ...snapshot, cards, warnings };
}

const PROJECTION_CACHE_MS = Math.max(1000, Number(process.env.PUBLIC_PROJECTION_CACHE_MS) || 30000);
let projectionSnapshotPromise = null;
let projectionSnapshotAt = 0;
const directProjectionCache = new Map();

function getProjectionSnapshot() {
  if (readNftOwnershipConfig()) return buildProjectionSnapshot();
  const now = Date.now();
  if (!projectionSnapshotPromise || now - projectionSnapshotAt >= PROJECTION_CACHE_MS) {
    projectionSnapshotAt = now;
    const promise = buildProjectionSnapshot();
    projectionSnapshotPromise = promise;
    promise.catch(() => {
      if (projectionSnapshotPromise === promise) projectionSnapshotPromise = null;
    });
    return promise;
  }
  return refreshCachedPublicFields(projectionSnapshotPromise);
}

function getDirectProjectionSnapshot(lookup, fresh = false) {
  if (lookup.core) return getIssuerProjectionSnapshot(lookup);
  if (lookup.chain === CANONICAL_PUBLIC_CHAIN_ID && readNftOwnershipConfig()) return buildDirectProjectionSnapshot(lookup);
  const now = Date.now();
  const key = keyFor(lookup.chain, lookup.artworkId);
  const cached = directProjectionCache.get(key);
  // A receipt-triggered lookup refreshes only one artwork. Coalesce repeated
  // requests for one second; never rebuild the full public corpus on refresh.
  if (cached && now - cached.createdAt < (fresh ? 1000 : PROJECTION_CACHE_MS)) return refreshCachedPublicFields(cached.promise, true);

  const cacheEntry = { createdAt: now, promise: null };
  const promise = buildDirectProjectionSnapshot(lookup).then(snapshot => {
    // A just-published artwork can legitimately miss the projection for a few
    // seconds. Share the in-flight read, but never retain that negative result
    // for the full projection TTL or the exact-artwork page cannot recover.
    if (snapshot?.cards?.length === 0 && directProjectionCache.get(key) === cacheEntry) {
      directProjectionCache.delete(key);
    }
    return snapshot;
  }, error => {
    if (directProjectionCache.get(key) === cacheEntry) directProjectionCache.delete(key);
    throw error;
  });
  cacheEntry.promise = promise;
  directProjectionCache.set(key, cacheEntry);
  if (directProjectionCache.size > 100) {
    directProjectionCache.delete(directProjectionCache.keys().next().value);
  }
  return promise;
}

async function getIssuerProjectionSnapshot(lookup, receiptRoute) {
  const config = readNftOwnershipConfig();
  if (config?.coreAddress !== lookup.core || config?.nftAddress !== lookup.nft) {
    throw Object.assign(new Error('Artwork not found for this contract pair.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
  }
  const boundary = receiptRoute?.boundary ?? await readNftOwnershipBoundary();
  if (boundary?.config.coreAddress !== lookup.core || boundary?.config.nftAddress !== lookup.nft) {
    throw Object.assign(new Error('Artwork ownership is updating. Please retry.'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
  }
  const snapshot = await buildDirectProjectionSnapshot(lookup, boundary);
  if (!snapshot.cards.length) return receiptRoute?.work && !snapshot.warnings.length ? null : snapshot;
  const [card] = snapshot.cards;
  const history = await readNftHistory(card, boundary);
  if (receiptRoute?.work && !historyCoversOrdinaryReceipt(receiptRoute.work, history)) {
    if (card.moderation_hidden) throw Object.assign(new Error('Artwork unavailable.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
    return null;
  }
  const recordedMint = receiptRoute?.work && history.lifecycle.find(event => event.event_name === 'SettlementCompleted');
  const registration = history?.lifecycle[0];
  if (snapshot.cards.length !== 1 || card.chain_id !== lookup.chain || card.artwork_id !== lookup.artworkId ||
      !history?.lifecycle_available || (card.minted && !history.rows[0].verified) ||
      JSON.stringify(history.rows[0]) !== JSON.stringify(snapshot.ownership.rows[0]) ||
      registration.transaction_hash !== card.transaction_hash || registration.block_number !== Number(card.block_number) ||
      registration.log_index !== card.registration_log_index || registration.event_data.metadataURI !== card.metadata_uri ||
      registration.event_data.creator?.toLowerCase() !== card.creator?.toLowerCase() ||
      (recordedMint && (String(recordedMint.event_data.tokenId) !== card.token_id ||
        recordedMint.event_data.winner?.toLowerCase() !== card.auction_winner_address ||
        (card.mint_transaction_hash && card.mint_transaction_hash !== recordedMint.transaction_hash)))) {
    throw Object.assign(new Error('Artwork registration is temporarily unavailable.'), { statusCode: 503, code: 'ARTWORKS_UNAVAILABLE' });
  }
  return { ...snapshot, ownership: history, cards: [{ ...card, core_address: config.coreAddress, nft_address: config.nftAddress,
    ...(recordedMint && { mint_transaction_hash: recordedMint.transaction_hash }) }] };
}

// Reuse the exact public projection for bounded private bookmark hydration.
// This helper never takes a staff session and never bypasses hidden visibility.
export async function readVisibleArtworkCard(chain, artworkId, responseScope, coreAddress) {
  if (process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true') {
    if (coreAddress !== receiptIssuer.core || chain !== receiptIssuer.chain) return null;
    return (await readActiveOrdinaryCatalog({ artworkId, limit: 1 })).data[0] ?? null;
  }
  const read = async () => {
  const snapshot = responseScope?.boundary
    ? await buildDirectProjectionSnapshot({ chain, artworkId }, responseScope.boundary)
    : await getDirectProjectionSnapshot({ chain, artworkId });
  if (snapshot.warnings.length) throw new Error('Artwork projection is unavailable');
  const card = snapshot.cards.find(row => Number(row.chain_id) === chain && String(row.artwork_id) === artworkId);
  if (chain === CANONICAL_PUBLIC_CHAIN_ID) {
    if (responseScope) responseScope.retain(snapshot.ownership);
    else await recheckNftOwnership(snapshot.ownership);
  }
  if (!card || card.moderation_hidden === true) return null;
  return process.env.ARTSOUL_AURA_SOURCES_ENABLED === 'true' ? (await withCatalogMintOrigins([card]))[0] : card;
  };
  return responseScope ? read() : readWithNftOwnershipRetry(read);
}

// Bounded search hydration reuses the public serializer once. The RPC returns
// per-work latest lifecycle rows and indexed metadata, not the latest-200 feed.
export async function readVisibleArtworkCards(chain, artworkIds, coreAddress, responseScope) {
  if (chain !== 84532 || !Array.isArray(artworkIds) || !artworkIds.length || artworkIds.length > 20 ||
      artworkIds.some(id => typeof id !== 'string' || !/^[1-9][0-9]{0,77}$/.test(id) || BigInt(id) >= 2n ** 256n) ||
      !/^0x[0-9a-f]{40}$/.test(coreAddress) || /^0x0{40}$/.test(coreAddress)) throw new Error('Invalid search page');
  const ids = [...new Set(artworkIds)];
  if (process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true') {
    if (coreAddress !== receiptIssuer.core) return [];
    const page = await readActiveOrdinaryCatalog({ artworkIds: ids, limit: ids.length });
    if (page.hasMore) throw new Error('The selected artworks are temporarily unavailable');
    const visible = new Map(page.data.map(card => [card.artwork_id, card]));
    return ids.map(id => visible.get(id)).filter(Boolean);
  }
  const read = async () => {
  const ownershipBoundary = responseScope ? responseScope.boundary : await readNftOwnershipBoundary();
  const data = await supabaseRest('rpc/read_public_search_cards', {
    method: 'POST', body: { p_artwork_ids: ids, p_core_address: coreAddress }
  });
  if (!data || ['artworks','metadata','auctions','settlements','listings','resales','signals'].some(key => !Array.isArray(data[key])) ||
      data.artworks.length > ids.length || data.metadata.length !== data.artworks.length || data.signals.length !== data.artworks.length ||
      data.artworks.some(row => Number(row.chain_id) !== chain || !ids.includes(row.artwork_id))) throw new Error('Invalid search projection');
  const warnings = [];
  const snapshot = await projectTableData({
    v41_artworks: data.artworks, v41_auctions: data.auctions, v41_settlements: data.settlements,
    v41_resale_listings: data.listings, v41_resale_history: data.resales, v41_floor_history: [],
    v41_bids: [], v41_trust_signals: [], artwork_social_signals: [], artwork_moderation_visibility: []
  }, warnings, null, {
    ownershipBoundary,
    metadataRows: data.metadata,
    socialSignals: new Map(data.artworks.map((row, index) => [keyFor(chain, row.artwork_id), data.signals[index]]))
  });
  if (warnings.length) throw new Error('Search profiles are unavailable');
  // A hide/reorg/URI replacement during hydration must not return stale media.
  const filter = `chain_id=eq.${chain}&artwork_id=in.(${ids.join(',')})&limit=${ids.length}`;
  const [visibility, existing] = await Promise.all([
    supabaseRest(`artwork_moderation_visibility?select=artwork_id::text,hidden&${filter}`),
    supabaseRest(`v41_artworks?select=artwork_id::text,metadata_uri,transaction_hash&${filter}`)
  ]);
  if (!Array.isArray(visibility) || !Array.isArray(existing) ||
      visibility.some(row => !ids.includes(row.artwork_id) || typeof row.hidden !== 'boolean') ||
      existing.some(row => !ids.includes(row.artwork_id))) throw new Error('Search visibility is unavailable');
  const hidden = new Set(visibility.filter(row => row.hidden).map(row => row.artwork_id));
  const current = new Map(existing.map(row => [row.artwork_id, row]));
  const cards = new Map(snapshot.cards.filter(card => !hidden.has(card.artwork_id) &&
    current.get(card.artwork_id)?.metadata_uri === card.metadata_uri &&
    current.get(card.artwork_id)?.transaction_hash === card.transaction_hash).map(card => [card.artwork_id, card]));
  if (responseScope) responseScope.retain(snapshot.ownership);
  else await recheckNftOwnership(snapshot.ownership);
  const visible = ids.map(id => cards.get(id)).filter(Boolean);
  return process.env.ARTSOUL_AURA_SOURCES_ENABLED === 'true' ? withCatalogMintOrigins(visible) : visible;
  };
  return responseScope ? read() : readWithNftOwnershipRetry(read);
}

function receiptCard(work) {
  const owner = receiptOwnership(work);
  return {
    id: `v41:${work.chain_id}:${work.artwork_id}`, source: 'ordinary_artwork_receipts',
    chain_id: work.chain_id, core_address: work.core_address, nft_address: work.nft_address,
    artwork_id: work.artwork_id, blockchain_id: work.artwork_id, network: 'baseSepolia',
    title: `Artwork #${work.artwork_id}`, creator: work.creator, creator_id: work.creator,
    block_number: work.block_number, registration_log_index: work.log_index, transaction_hash: work.transaction_hash,
    minted: work.token_id ? true : null, token_id: work.token_id, mint_transaction_hash: work.sale_hash,
    primary_sale_eth: work.token_id ? weiToEth(work.price_wei) : null,
    auction_winner_address: work.first_collector, current_owner_address: owner?.address ?? null,
    ownership_status: owner ? 'verified' : 'unavailable',
    ...(owner && { ownership_block: owner.block, ...(owner.time && { ownership_block_time: owner.time }) }),
    ownership_profiles: Object.fromEntries([work.creator, work.first_collector, owner?.address].filter(Boolean).map(wallet => [wallet, null])),
    bids: []
  };
}

function receiptCardResponse(work, requestQuery) {
  if (!work) throw Object.assign(new Error('Artwork unavailable.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
  if (requestQuery.owner) throw Object.assign(new Error('Current ownership is unavailable.'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
  const card = receiptCard(work);
  const data = filterCards([card], requestQuery);
  return { cacheControl: 'private, no-store', body: { success: true, source: card.source, data, count: data.length,
    complete: false, public_metrics: null, suppressed_artwork_ids: [], warnings: [] } };
}

export async function readActiveOrdinaryCatalog(options) {
  const { rows, hasMore } = await activeOrdinaryReceiptPage(options);
  const media = await Promise.all(rows.map(async work => {
    let uri = '';
    try { uri = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(work.metadata_uri_hex, 'hex')); }
    catch { /* A registration can contain bytes that are not a media URL. */ }
    const mediaSource = allowedArtworkUrl(uri) ? uri : null;
    const metadata = mediaSource ? await loadMetadataCached(mediaSource) : {};
    const fields = publicMetadataFields(work, metadata);
    if (!metadata.name && !metadata.title && work.catalog_title) fields.title = work.catalog_title;
    return { ...fields, metadata_uri: mediaSource, moderation_hidden: false };
  }));
  let visible = rows;
  if (rows.length) {
    // Moderation or a new sale may have changed while fetching the media.
    // Keep only media bound to the same visible registration, then project
    // the current receipt and owner even when a checkpoint advanced mid-read.
    const current = await activeOrdinaryReceiptPage(options);
    if (current.hasMore !== hasMore || current.rows.length !== rows.length || current.rows.some((row, i) =>
      ['artwork_id','transaction_hash','metadata_uri_hex','catalog_title'].some(key => row[key] !== rows[i][key]))) throw creatorUnavailable();
    visible = current.rows;
  }
  const data = visible.map((work, i) => ({ ...receiptCard(work), ...media[i] }));
  return { data, hasMore, nextBefore: hasMore ? rows.at(-1).artwork_id : null };
}

async function activeCatalogResponse(query, lookup) {
  if (query.owner) throw Object.assign(new Error('Current ownership is unavailable.'), { statusCode: 503, code: 'NFT_OWNERSHIP_UNAVAILABLE' });
  if (['auctions', 'marketplace'].includes(query.view)) throw Object.assign(new Error('Current listings are temporarily unavailable.'), {
    statusCode: 503, code: 'ARTWORKS_UNAVAILABLE'
  });
  const creatorScope = parseCreatorScope(query);
  const limit = creatorScope?.limit ?? Math.trunc(Math.min(Math.max(toNumber(query.limit) || 100, 1), 200));
  if ((!lookup && (query.id || query.artwork_id)) || (query.chain_id && ![84532, '84532'].includes(query.chain_id)) ||
      (creatorScope?.cursor && creatorScope.cursor.chain !== receiptIssuer.chain) ||
      (query.before_artwork_id !== undefined && (lookup || creatorScope || !creatorUint(query.before_artwork_id)))) throw invalidCreatorScope();
  const page = await readActiveOrdinaryCatalog({ limit, before: creatorScope?.cursor?.id ?? query.before_artwork_id, creator: creatorScope?.creator,
    artworkId: lookup?.artworkId });
  if (lookup && !page.data.length) throw Object.assign(new Error('Artwork unavailable.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
  const data = filterCards(page.data, query);
  const last = page.data.at(-1);
  return { cacheControl: 'private, no-store', body: { success: true, source: 'ordinary_artwork_receipts', data, count: data.length,
    active_catalog: { chain_id: receiptIssuer.chain, core_address: receiptIssuer.core, nft_address: receiptIssuer.nft,
      market_activity_available: false },
    ...(!lookup && !creatorScope && { next_before_artwork_id: page.nextBefore }),
    ...(creatorScope && { creator_page: { has_more: page.hasMore, next_cursor: page.hasMore ? `${last.block_number}:${last.chain_id}:${last.artwork_id}` : null } }),
    complete: false, public_metrics: null, suppressed_artwork_ids: [], warnings: [] } };
}

export default async function handler(req, res) {
  if (!allowMethods(req, res, ['GET'])) return;

  try {
    const response = await readWithNftOwnershipRetry(async () => {
    const requestQuery = req.query || {};
    const receiptsEnabled = process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED === 'true';
    if (requestQuery.view === 'registration_receipts') {
      if (!receiptsEnabled) throw Object.assign(new Error('Registration catalog unavailable.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
      return { cacheControl: 'private, no-store', body: await readOrdinaryReceiptPage(requestQuery) };
    }
    const directLookup = parseDirectLookup(requestQuery);
    const activeCatalog = process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true';
    const earlierLookup = activeCatalog && directLookup?.core && earlierIssuer({ core_address: directLookup.core, nft_address: directLookup.nft });
    const archive = activeCatalog && (requestQuery.view === 'archive' || (directLookup && (!directLookup.core || earlierLookup)));
    if (activeCatalog && directLookup?.core && !earlierLookup &&
        (archive || directLookup.core !== receiptIssuer.core || directLookup.nft !== receiptIssuer.nft)) {
      throw Object.assign(new Error('Artwork unavailable.'), { statusCode: 404, code: 'ARTWORK_NOT_FOUND' });
    }
    if (activeCatalog && !archive) {
      return activeCatalogResponse(requestQuery, directLookup);
    }
    const receiptRoute = !archive && receiptsEnabled && directLookup?.core ? await ordinaryReceiptRoute(directLookup) : null;
    if (receiptRoute?.partial) return receiptCardResponse(receiptRoute.work, requestQuery);
    const creatorScope = directLookup ? null : parseCreatorScope(requestQuery);
    const snapshot = receiptRoute ? await getIssuerProjectionSnapshot(directLookup, receiptRoute) : directLookup
      ? await getDirectProjectionSnapshot(archive ? { chain: directLookup.chain, artworkId: directLookup.artworkId } : directLookup, requestQuery.fresh === '1')
      : creatorScope ? await buildCreatorProjectionSnapshot(creatorScope) : await getProjectionSnapshot();
    if (!snapshot) return receiptCardResponse(await readOrdinaryReceipts(directLookup), requestQuery);
    const { cards, bids, diagnostics, warnings, publicMetrics, ownership, deferredMetadata, creatorPage } = snapshot;
    // A failed source read is not an empty catalogue. In particular, quota
    // restrictions must not become CDN-cacheable successful empty responses.
    if (warnings.some(warning => warning.table === 'v41_artworks')) {
      throw Object.assign(new Error('Artworks are temporarily unavailable. Please try again later.'), {
        code: 'ARTWORKS_UNAVAILABLE', statusCode: 503
      });
    }
    const suppressedArtworkIds = cards
      .filter(card => card.moderation_hidden === true)
      .map(card => card.id);
    const isDirectArtworkLookup = Boolean(validateArtworkId(requestQuery.id)) ||
      Boolean(protocolId(requestQuery.artwork_id));
    const moderationAccess = isDirectArtworkLookup && suppressedArtworkIds.length > 0
      ? await getModerationAccess(req)
      : { canModerate: false };
    const visibleCards = cards.filter(card =>
      card.moderation_hidden !== true || (isDirectArtworkLookup && moderationAccess.canModerate)
    );
    if (ownership && requestQuery.owner && (cards.length >= 200 || warnings.length || visibleCards.some(card => card.ownership_status === 'unavailable'))) {
      throw Object.assign(new Error('The complete collection is temporarily unavailable. Please retry.'), { code: 'NFT_OWNERSHIP_UNAVAILABLE', statusCode: 503 });
    }
    let filteredCards = filterCards(archive ? visibleCards.filter(earlierRecord) : visibleCards, requestQuery);
    let hydratedNow = false;
    if (deferredMetadata) {
      const missing = filteredCards.filter(card => !deferredMetadata.has(card.id));
      if (missing.length) {
        const metadata = await loadFeedMetadata(missing);
        missing.forEach((card, index) => deferredMetadata.set(card.id, metadata[index]));
        hydratedNow = true;
      }
      filteredCards = filteredCards.map(card => ({ ...card, ...publicMetadataFields(card, deferredMetadata.get(card.id)) }));
    }
    if (process.env.ARTSOUL_AURA_SOURCES_ENABLED === 'true') filteredCards = await withCatalogMintOrigins(filteredCards);
    // Visibility may change while a cold page is hydrating. A failed or late
    // hide read must never publish the hydrated history/card to a public viewer.
    if (directLookup?.core || (deferredMetadata && (hydratedNow || process.env.ARTSOUL_AURA_SOURCES_ENABLED === 'true'))) {
      const latestVisibility = moderationVisibilityByArtwork(await (creatorScope ? readCreatorVisibility(cards) : readPageVisibility(cards)));
      const lateHidden = cards.filter(card => latestVisibility.get(keyFor(card.chain_id, card.artwork_id))?.hidden === true);
      const blocked = new Set(lateHidden.map(card => card.id));
      for (const id of blocked) if (!suppressedArtworkIds.includes(id)) suppressedArtworkIds.push(id);
      // A late restore is left for the next read, and late hide wins now.
      filteredCards = filteredCards.filter(card => !blocked.has(card.id) || moderationAccess.canModerate);
    }
    const data = isDirectArtworkLookup
      ? filteredCards.map(card => ({
          ...card, ...(archive && earlierLookup && { core_address: directLookup.core, nft_address: directLookup.nft }),
          bids: bids.get(keyFor(card.chain_id, card.auction_id)) || []
        }))
      : filteredCards;

    // CDN/browser caches must not keep names or avatars after content is hidden.
    // Expensive lifecycle reads retain the bounded server-side snapshot above.
    if (!directLookup || directLookup.chain === CANONICAL_PUBLIC_CHAIN_ID) await recheckNftOwnership(ownership);
    const cacheControl = 'private, no-store';

    return { cacheControl, body: {
      success: true,
      source: 'v41_projection',
      data,
      count: data.length,
      ...(!activeCatalog && !directLookup && !creatorScope && receiptsEnabled &&
        { receipt_catalog: { chain_id: receiptIssuer.chain, core_address: receiptIssuer.core, nft_address: receiptIssuer.nft } }),
      suppressed_artwork_ids: suppressedArtworkIds,
      public_metrics: isDirectArtworkLookup || archive ? null : publicMetrics,
      ...(creatorPage ? { creator_page: creatorPage } : {}),
      diagnostics,
      warnings
    } };
    });
    res.setHeader('Cache-Control', response.cacheControl);
    return res.status(200).json(response.body);
  } catch (error) {
    res.setHeader('Cache-Control', 'private, no-store');
    sendError(res, error);
  }
}
