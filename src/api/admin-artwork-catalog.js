import { supabaseRest } from './backend.js';
import { allowedArtworkUrl, readArtworkMetadata } from './safe-artwork-fetch.js';
import { getMediaType, getMediaUrl, getPosterUrl } from './routes/public/artworks.js';
import { receiptIssuer } from './ordinary-artwork-receipts.js';

export function catalogArtworkId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,77}$/.test(value) && BigInt(value) < 2n ** 256n ? value : '';
}

export async function readAdminArtworkCatalog({ before = null, ids = null, archive = false } = {}) {
  const active = !archive && process.env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true';
  if (active && (process.env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== receiptIssuer.core ||
      process.env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== receiptIssuer.nft)) {
    throw new Error('The active artwork issuer is unavailable.');
  }
  const rows = active ? await supabaseRest('ordinary_catalog_visibility?' + new URLSearchParams({
    select: 'chain_id,core_address,nft_address,artwork_id::text,hidden,archive_hold,hidden_reason,visibility_updated_at:updated_at,metadata_uri_hex',
    chain_id: 'eq.' + receiptIssuer.chain, core_address:'eq.' + receiptIssuer.core, nft_address:'eq.' + receiptIssuer.nft,
    ...(before && {artwork_id:'lt.' + before}), ...(ids && {artwork_id:'in.(' + ids.join(',') + ')'}),
    order:'artwork_id.desc', limit: String(ids ? ids.length : 26)
  })) : await supabaseRest('rpc/read_admin_artwork_catalog', {
    method: 'POST', body: { p_before: before, p_limit: ids ? ids.length : 26, p_ids: ids }
  });
  if (!Array.isArray(rows) || rows.length > (ids ? ids.length : 26)
      || new Set(rows.map(row => row.artwork_id)).size !== rows.length
      || rows.some(row => row.chain_id !== 84532 || !catalogArtworkId(row.artwork_id)
        || (ids && !ids.includes(row.artwork_id)) || typeof row.hidden !== 'boolean'
        || (active && (row.core_address !== receiptIssuer.core || row.nft_address !== receiptIssuer.nft ||
          typeof row.archive_hold !== 'boolean' || typeof row.metadata_uri_hex !== 'string' ||
          !/^(?:[a-f0-9]{2}){1,2048}$/.test(row.metadata_uri_hex))))) {
    throw new Error('Invalid admin artwork catalog response');
  }
  const hasMore = !ids && rows.length === 26;
  const page = hasMore ? rows.slice(0,25) : rows;
  const artworks = await Promise.all(page.map(async row => {
    // Indexed metadata must match the current registration in the RPC. A cold
    // catalog page may safely fetch its missing metadata, but a complaint queue
    // never starts up to 200 remote metadata reads just to render previews.
    let uri = row.metadata_uri;
    if (active) {
      try { uri = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(row.metadata_uri_hex, 'hex')); }
      catch { uri = ''; }
    }
    const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? row.metadata : ids || !uri ? {} : await readArtworkMetadata(uri);
    const mediaType = getMediaType(metadata);
    const rawMedia = getMediaUrl(metadata, mediaType);
    const safeUrl = value => allowedArtworkUrl(value)?.href || '';
    const counts = {};
    for (const name of ['report_count','pending_count','actioned_count','donation_report_count']) {
      if (active) { counts[name] = null; continue; }
      const count = Number(row[name]);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid admin report count');
      counts[name] = count;
    }
    return {
      chain_id: 84532, artwork_id: row.artwork_id,
      ...(active && { core_address: row.core_address, nft_address: row.nft_address, archive_hold: row.archive_hold }),
      title: String(metadata.name || metadata.title || row.title || `Artwork #${row.artwork_id}`).slice(0,512),
      media_type: mediaType, media_url: safeUrl(rawMedia), poster_url: safeUrl(getPosterUrl(metadata,rawMedia)),
      hidden: row.hidden, hidden_reason: row.hidden_reason || null,
      visibility_updated_at: row.visibility_updated_at || null, ...counts
    };
  }));
  return { artworks, next: hasMore ? page.at(-1).artwork_id : null };
}
