import { allowMethods, sendError, supabaseRest, validateArtworkId } from '../../backend.js';
import { getModerationAccess } from '../../moderation-access.js';
import { ordinaryReceiptRoute, historyCoversOrdinaryReceipt, readOrdinaryReceipts, receiptOwnership } from '../../ordinary-artwork-receipts.js';
import { readNftOwnershipBoundary, readNftHistory, recheckNftOwnership, readWithNftOwnershipRetry } from '../../nft-ownership.js';

const PUBLIC_CHAIN_IDS = new Set([84532, 11155111]);
const MAX_ROWS_PER_SOURCE = 200;

function normalizeText(value) {
  return String(value ?? '').trim();
}

function protocolId(value) {
  const text = normalizeText(value);
  return /^\d{1,78}$/.test(text) && text !== '0' ? text : '';
}

function addressOrNull(value) {
  const text = normalizeText(value);
  return /^0x[a-fA-F0-9]{40}$/.test(text) && !/^0x0{40}$/i.test(text) ? text : null;
}

function toNumber(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function weiToEth(value) {
  if (typeof value !== 'string' && typeof value !== 'bigint' &&
      !(typeof value === 'number' && Number.isSafeInteger(value))) return null;
  const text = normalizeText(value);
  if (!/^\d{1,78}$/.test(text)) return null;

  const wei = BigInt(text);
  if (wei >= 2n ** 256n) return null;
  const base = 10n ** 18n;
  const whole = wei / base;
  const fraction = (wei % base).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function projectionOrder(left = {}, right = {}) {
  const blockDelta = toNumber(left.block_number) - toNumber(right.block_number);
  if (blockDelta !== 0) return blockDelta;
  const logDelta = toNumber(left.log_index) - toNumber(right.log_index);
  if (logDelta !== 0) return logDelta;
  return new Date(left.indexed_at || 0).getTime() - new Date(right.indexed_at || 0).getTime();
}

function eventBase(type, row = {}) {
  return {
    type,
    block_number: toNumber(row.block_number),
    log_index: toNumber(row.log_index),
    transaction_hash: normalizeText(row.transaction_hash) || null,
    recorded_at: row.indexed_at || null
  };
}

function buildTimeline({ artwork, auctions, endings, settlements, resaleHistory, listingEvents, transfers = [] }) {
  const events = [];
  const creatorAddress = addressOrNull(artwork.creator);

  events.push({
    ...eventBase('artwork_registered', artwork),
    creator_address: creatorAddress
  });

  for (const auction of auctions) {
    events.push({
      ...eventBase('auction_started', auction),
      auction_id: protocolId(auction.auction_id),
      creator_address: addressOrNull(auction.creator) || creatorAddress,
      start_price: weiToEth(auction.start_price),
      duration_seconds: toNumber(auction.duration)
    });
  }

  for (const ending of endings) {
    events.push({
      ...eventBase('auction_ended', ending),
      auction_id: protocolId(ending.auction_id),
      highest_bidder_address: addressOrNull(ending.winner),
      winning_bid: weiToEth(ending.winning_bid),
      settlement_deadline: ending.settlement_deadline || null
    });
  }

  for (const settlement of settlements) {
    const status = normalizeText(settlement.settlement_status).toLowerCase();
    const type = status === 'completed'
      ? 'settlement_completed'
      : status === 'defaulted'
        ? 'settlement_defaulted'
        : 'settlement_pending';
    events.push({
      ...eventBase(type, settlement),
      auction_id: protocolId(settlement.auction_id),
      first_collector_address: status === 'completed' ? addressOrNull(settlement.winner) : null,
      highest_bidder_address: status === 'completed' ? null : addressOrNull(settlement.winner),
      final_price: weiToEth(settlement.final_price),
      token_id: protocolId(settlement.token_id)
    });
  }

  for (const resale of resaleHistory) {
    events.push({
      ...eventBase('resale_completed', resale),
      token_id: protocolId(resale.token_id),
      seller_address: addressOrNull(resale.seller),
      owner_address: addressOrNull(resale.buyer),
      price: weiToEth(resale.price)
    });
  }

  // Current listing rows are mutable state, including eventless cancellation
  // reconciliation. Only immutable logs can describe historical price changes.
  for (const listing of listingEvents) {
    const data = listing.event_data || {};
    events.push({
      ...eventBase('resale_listed', listing),
      token_id: protocolId(data.tokenId),
      owner_address: addressOrNull(data.seller),
      price: weiToEth(data.price)
    });
  }

  for (const transfer of transfers) {
    events.push({ ...transfer, type: 'nft_transferred' });
  }
  return events.sort(projectionOrder);
}

function firstCompletedSettlement(settlements) {
  return settlements
    .filter(row => normalizeText(row.settlement_status).toLowerCase() === 'completed')
    .sort(projectionOrder)[0] || null;
}

function verifiedTimeline(history) {
  const rows = name => history.lifecycle.filter(row => row.event_name === name);
  const registration = history.lifecycle[0];
  return buildTimeline({
    artwork: { ...registration, creator: registration.event_data.creator },
    auctions: rows('AuctionCreated').map(row => ({ ...row, auction_id: row.event_data.auctionId,
      creator: row.event_data.creator, start_price: row.event_data.startPrice, duration: row.event_data.duration })),
    endings: rows('AuctionEnded').map(row => ({ ...row, auction_id: row.event_data.auctionId,
      winner: row.event_data.winner, winning_bid: row.event_data.winningBid,
      settlement_deadline: toNumber(row.event_data.settlementDeadline) > 0
        ? new Date(toNumber(row.event_data.settlementDeadline) * 1000).toISOString() : null })),
    settlements: history.lifecycle.filter(row => ['SettlementCompleted', 'SettlementDefaulted'].includes(row.event_name))
      .map(row => ({ ...row, auction_id: row.event_data.auctionId, winner: row.event_data.winner,
        token_id: row.event_data.tokenId, final_price: row.event_data.finalPrice,
        settlement_status: row.event_name === 'SettlementCompleted' ? 'completed' : 'defaulted' })),
    resaleHistory: rows('ResaleCompleted').map(row => ({ ...row, token_id: row.event_data.tokenId,
      seller: row.event_data.seller, buyer: row.event_data.buyer, price: row.event_data.price })),
    listingEvents: rows('ResaleListed'),
    transfers: history.transfers
  });
}

function latestResale(resales) {
  return [...resales].sort((left, right) => projectionOrder(right, left))[0] || null;
}

async function readRows(path) {
  const rows = await supabaseRest(path);
  return Array.isArray(rows) ? rows : [];
}

// A missing moderation row is the normal visible state; an invalid response is not.
async function readProvenanceVisibility(chainId, artworkId) {
  try {
    const rows = await supabaseRest(
      'artwork_moderation_visibility?select=chain_id,artwork_id::text,hidden&' +
      `chain_id=eq.${chainId}&artwork_id=eq.${artworkId}&limit=2`
    );
    if (!Array.isArray(rows) || rows.length > 1 || rows.some(row =>
      !row || ![chainId, String(chainId)].includes(row.chain_id) ||
      row.artwork_id !== artworkId || typeof row.hidden !== 'boolean')) {
      throw new Error('Invalid provenance visibility');
    }
    return rows[0]?.hidden === true;
  } catch {
    throw Object.assign(new Error('Artwork visibility is temporarily unavailable. Please retry.'), {
      code: 'ARTWORKS_UNAVAILABLE', statusCode: 503
    });
  }
}

async function mayReadProvenance(req, hidden) {
  if (!hidden) return true;
  return (await getModerationAccess(req)).canModerate === true;
}

async function historyPage(path) {
  const ordered = path + '&order=block_number.asc,log_index.asc';
  const { data: rows, contentRange } = await supabaseRest(ordered + `&limit=${MAX_ROWS_PER_SOURCE + 1}`, {
    headers: { Prefer: 'count=estimated' }, includeContentRange: true
  });
  if (!Array.isArray(rows)) throw new Error('Invalid provenance history page');
  if (rows.length > MAX_ROWS_PER_SOURCE) return { rows: rows.slice(0, MAX_ROWS_PER_SOURCE), more: true };
  if (!rows.length) return { rows, more: false };

  // PostgREST counts exactly through db-max-rows. Above the cap it returns
  // at least the observed cap + 1, even when the planner estimates less.
  const range = /^0-(\d+)\/(\d+)$/.exec(contentRange || '');
  if (range && Number(range[1]) === rows.length - 1 && Number(range[2]) >= rows.length) {
    return { rows, more: Number(range[2]) > rows.length };
  }
  // If a proxy removed the count, a one-row probe at this bounded offset
  // distinguishes an exact fit from an unseen next row.
  const next = await supabaseRest(ordered + `&offset=${rows.length}&limit=1`);
  if (!Array.isArray(next)) throw new Error('Invalid provenance history continuation');
  return { rows, more: next.length > 0 };
}

function receiptTimelineResponse(work) {
  if (!work) return { statusCode: 404, body: { error: 'ARTWORK_NOT_FOUND' } };
  const auctions = work.open_hash ? [{ auction_id: work.auction_id, creator: work.creator, start_price: work.start_wei,
    duration: work.duration_seconds, transaction_hash: work.open_hash, block_number: work.open_block,
    log_index: work.open_log, indexed_at: work.open_time }] : [];
  const endings = work.open_hash ? [{ auction_id: work.auction_id, winner: work.first_collector, winning_bid: work.price_wei,
    transaction_hash: work.sale_hash, block_number: work.sale_block, log_index: work.close_log,
    indexed_at: work.mint_time, settlement_deadline: work.payment_deadline }] : [];
  const settlements = work.token_id ? [{ auction_id: work.auction_id, token_id: work.token_id, winner: work.first_collector,
    final_price: work.price_wei, settlement_status: 'completed', transaction_hash: work.sale_hash,
    block_number: work.sale_block, log_index: work.sale_log, indexed_at: work.mint_time }] : [];
  const movements = work.token_movements?.slice(0, MAX_ROWS_PER_SOURCE) ?? [];
  const resaleHistory = movements.filter(event => event.resale_wei !== null).map(event => ({
    token_id: work.token_id, block_number: event.block_number, log_index: event.log_index - 1,
    transaction_hash: event.transaction_hash, indexed_at: event.block_time,
    seller: event.from_wallet, buyer: event.to_wallet, price: event.resale_wei
  }));
  const transfers = movements.map(event => ({ token_id: work.token_id, block_number: event.block_number,
    log_index: event.log_index, transaction_hash: event.transaction_hash, recorded_at: event.block_time,
    from_address: event.from_wallet, to_address: event.to_wallet }));
  const events = buildTimeline({ artwork: work, settlements, auctions, endings, resaleHistory, listingEvents: [], transfers });
  if (work.bid_hash) {
    const bid = {transaction_hash:work.bid_hash,block_number:work.bid_block,recorded_at:work.bid_time,auction_id:work.auction_id};
    events.push({...bid,type:'bid_accepted',log_index:work.bid_log,bidder_address:work.first_collector,price:weiToEth(work.price_wei)},
      {...bid,type:'auction_extended',log_index:work.extended_log,new_deadline:work.new_deadline});
    events.sort(projectionOrder);
  }
  const complete = Boolean(work.history_block && !work.token_moved);
  const owner = receiptOwnership(work);
  const transfersComplete = work.token_owner && !work.transfer_pending && Array.isArray(work.token_movements) && work.token_movements.length <= MAX_ROWS_PER_SOURCE;
  return { statusCode: 200, body: { success: true, source: 'ordinary_artwork_receipts', chain_id: work.chain_id,
    artwork_id: work.artwork_id, core_address: work.core_address, nft_address: work.nft_address,
    roles: { creator_address: work.creator, first_collector_address: work.first_collector,
      current_owner_address: owner?.address ?? null },
    ...(work.token_owner && { token_verified_through: { block_number: work.token_through_block, block_hash: work.token_through_hash } }),
    ...(complete && {verified_through:{block_number:work.history_block,block_hash:work.history_hash,block_time:work.history_time}}),
    events, complete, truncated_sources: complete ? [] : transfersComplete ? ['lifecycle'] : ['lifecycle', 'transfers'] } };
}

export default async function handler(req, res) {
  // Visibility may change at any time. Never reuse a previous public response.
  res.setHeader('Cache-Control', 'private, no-store');
  if (!allowMethods(req, res, ['GET'])) return;

  try {
    const response = await readWithNftOwnershipRetry(async () => {
    const query = req.query || {};
    const chainId = Number(query.chain_id);
    const artworkId = protocolId(validateArtworkId(query.artwork_id));
    const scoped = Object.hasOwn(query, 'core_address') || Object.hasOwn(query, 'nft_address');
    const core = typeof query.core_address === 'string' && addressOrNull(query.core_address)?.toLowerCase();
    const nft = typeof query.nft_address === 'string' && addressOrNull(query.nft_address)?.toLowerCase();
    const scalarId = typeof query.artwork_id === 'string' || Number.isSafeInteger(query.artwork_id);
    if (!PUBLIC_CHAIN_IDS.has(chainId) || !artworkId || (scoped && (!core || !nft || core === nft ||
        !scalarId || artworkId.startsWith('0') || BigInt(artworkId) >= 2n ** 256n))) {
      return { statusCode: 400, body: { error: 'INVALID_ARTWORK_LOOKUP' } };
    }

    const lookup = { chain: chainId, artworkId, core, nft };
    const receiptRoute = scoped && process.env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED === 'true' ? await ordinaryReceiptRoute(lookup, { movements: true }) : null;
    if (receiptRoute?.partial) return receiptTimelineResponse(receiptRoute.work);
    const chainFilter = `eq.${chainId}`;
    const artworkFilter = `eq.${artworkId}`;
    const ownershipBoundary = chainId === 84532 ? receiptRoute?.boundary ?? await readNftOwnershipBoundary() : null;
    if (scoped && (ownershipBoundary?.config.coreAddress !== core || ownershipBoundary?.config.nftAddress !== nft)) {
      return { statusCode: 404, cacheControl: 'private, no-store', body: { error: 'ARTWORK_NOT_FOUND' } };
    }
    const [artworkRows, hidden] = await Promise.all([
      readRows(
        'v41_artworks?select=chain_id,artwork_id::text,creator,minted,token_id::text,block_number,transaction_hash,log_index,indexed_at' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&limit=1`
      ),
      readProvenanceVisibility(chainId, artworkId)
    ]);

    const artwork = artworkRows[0] || null;
    if (!hidden && !artwork && receiptRoute?.work) return receiptTimelineResponse(await readOrdinaryReceipts(lookup));
    if (!artwork || (scoped && (Number(artwork.chain_id) !== chainId || artwork.artwork_id !== artworkId))) {
      return { statusCode: 404, body: { error: 'ARTWORK_NOT_FOUND' } };
    }

    if (!await mayReadProvenance(req, hidden)) {
      return { statusCode: 404, body: { error: 'ARTWORK_UNAVAILABLE' } };
    }

    const history = ownershipBoundary ? await readNftHistory(artwork, ownershipBoundary) : null;
    const proof = history?.rows[0];
    if (receiptRoute?.work && !historyCoversOrdinaryReceipt(receiptRoute.work, history)) {
      return receiptTimelineResponse(await readOrdinaryReceipts(lookup));
    }
    if (history && (!history.lifecycle_available || (artwork.minted && !proof?.verified))) {
      throw Object.assign(new Error('Ownership history is temporarily unavailable. Please retry.'), { code: 'NFT_OWNERSHIP_UNAVAILABLE', statusCode: 503 });
    }
    if (history) {
      const truncatedSources = [];
      if (!history.lifecycle_complete) truncatedSources.push('lifecycle');
      if (artwork.minted && !history.complete) truncatedSources.push('transfers');
      // A hide or an indeterminate decision during history hydration must not publish the timeline.
      if (!await mayReadProvenance(req, await readProvenanceVisibility(chainId, artworkId))) {
        return { statusCode: 404, body: { error: 'ARTWORK_UNAVAILABLE' } };
      }
      await recheckNftOwnership(history);
      return { statusCode: 200, cacheControl: 'private, no-store', body: {
        success: true, source: 'v41_provenance_projection', chain_id: chainId, artwork_id: artworkId,
        ...(scoped && { core_address: history.config.coreAddress, nft_address: history.config.nftAddress }),
        roles: { creator_address: addressOrNull(history.lifecycle[0].event_data.creator),
          first_collector_address: proof.first_collector_address, current_owner_address: proof.current_owner_address },
        events: verifiedTimeline(history), complete: truncatedSources.length === 0, truncated_sources: truncatedSources
      } };
    }
    const tokenId = protocolId(artwork.token_id);
    const emptyPage = { rows: [], more: false };
    const auctionsPromise = historyPage(
      'v41_auctions?select=chain_id,auction_id::text,artwork_id::text,creator,start_price::text,duration,block_number,transaction_hash,log_index,indexed_at' +
      `&chain_id=${chainFilter}&artwork_id=${artworkFilter}`
    );
    const endingsPromise = auctionsPromise.then(auctions => {
      const auctionIds = auctions.rows.map(row => protocolId(row.auction_id)).filter(Boolean);
      return auctionIds.length > 0
        ? historyPage(
            'v41_auction_endings?select=chain_id,auction_id::text,winner,winning_bid::text,settlement_deadline,block_number,transaction_hash,log_index,indexed_at' +
            `&chain_id=${chainFilter}&auction_id=in.(${auctionIds.join(',')})`
          )
        : emptyPage;
    });
    const [auctions, settlements, resaleHistory, listingRows, endings, listingEvents] = await Promise.all([
      auctionsPromise,
      historyPage(
        'v41_settlements?select=chain_id,auction_id::text,artwork_id::text,winner,final_price::text,token_id::text,settlement_status,block_number,transaction_hash,log_index,indexed_at' +
        `&chain_id=${chainFilter}&artwork_id=${artworkFilter}`
      ),
      tokenId
        ? historyPage(
            'v41_resale_history?select=chain_id,token_id::text,seller,buyer,price::text,block_number,transaction_hash,log_index,indexed_at' +
            `&chain_id=${chainFilter}&token_id=eq.${tokenId}`
          )
        : emptyPage,
      tokenId
        ? readRows(
            'v41_resale_listings?select=chain_id,token_id::text,seller,price::text,active,block_number,transaction_hash,log_index,indexed_at' +
            `&chain_id=${chainFilter}&token_id=eq.${tokenId}&active=eq.true&limit=1`
          )
        : [],
      endingsPromise,
      tokenId
        ? historyPage(
            'contract_events?select=chain_id,event_name,event_data,block_number,transaction_hash,log_index,indexed_at' +
            `&chain_id=${chainFilter}&event_name=eq.ResaleListed&event_data->>tokenId=eq.${tokenId}`
          )
        : emptyPage
    ]);

    // Long timelines keep their oldest entries. Resolve roles beyond that page
    // with one indexed row per missing source, only when the work has minted.
    const visibleSettlement = firstCompletedSettlement(settlements.rows);
    const [completedSettlement, latestResaleRow] = await Promise.all([
      artwork.minted && settlements.more && !visibleSettlement
        ? readRows('v41_settlements?select=winner' +
            `&chain_id=${chainFilter}&artwork_id=${artworkFilter}&settlement_status=eq.completed` +
            '&order=block_number.asc,log_index.asc&limit=1').then(rows => rows[0])
        : visibleSettlement,
      artwork.minted && resaleHistory.more
        ? readRows('v41_resale_history?select=buyer' +
            `&chain_id=${chainFilter}&token_id=eq.${tokenId}&order=block_number.desc,log_index.desc&limit=1`)
            .then(rows => rows[0])
        : latestResale(resaleHistory.rows)
    ]);
    const activeListing = listingRows[0] || null;
    const firstCollectorAddress = addressOrNull(completedSettlement?.winner);
    const latestBuyer = addressOrNull(latestResaleRow?.buyer);
    if (artwork.minted && resaleHistory.more && !latestBuyer) {
      throw Object.assign(new Error('Resale ownership is temporarily unavailable. Please retry.'), {
        code: 'NFT_OWNERSHIP_UNAVAILABLE', statusCode: 503
      });
    }
    const currentOwnerAddress = artwork.minted === true
      ? (latestBuyer || addressOrNull(activeListing?.seller) || firstCollectorAddress)
      : null;
    const truncatedSources = Object.entries({ auctions, endings, settlements, resales: resaleHistory, listings: listingEvents })
      .filter(([, page]) => page.more)
      .map(([source]) => source);
    if (!await mayReadProvenance(req, await readProvenanceVisibility(chainId, artworkId))) {
      return { statusCode: 404, body: { error: 'ARTWORK_UNAVAILABLE' } };
    }
    if (chainId === 84532) await recheckNftOwnership(ownershipBoundary);

    const cacheControl = 'private, no-store';
    return { statusCode: 200, cacheControl, body: {
      success: true,
      source: 'v41_provenance_projection',
      chain_id: chainId,
      artwork_id: artworkId,
      roles: {
        creator_address: addressOrNull(artwork.creator),
        first_collector_address: firstCollectorAddress,
        current_owner_address: currentOwnerAddress
      },
      events: buildTimeline({
        artwork,
        auctions: auctions.rows,
        endings: endings.rows,
        settlements: settlements.rows,
        resaleHistory: resaleHistory.rows,
        listingEvents: listingEvents.rows
      }),
      complete: truncatedSources.length === 0,
      truncated_sources: truncatedSources
    } };
    });
    if (response.cacheControl) res.setHeader('Cache-Control', response.cacheControl);
    return res.status(response.statusCode).json(response.body);
  } catch (error) {
    res.setHeader('Cache-Control', 'private, no-store');
    sendError(res, error);
  }
}
