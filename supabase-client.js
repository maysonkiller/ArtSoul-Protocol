// Supabase Client Configuration for ArtSoul Marketplace
// Created: 2026-04-26
// Updated: 2026-04-28 - Added authentication support

const supabaseSingleton = window.ArtSoulSupabaseSingleton = window.ArtSoulSupabaseSingleton || {
    client: null,
    initPromise: null,
    configPromise: null,
    initLogged: false
};

async function loadSupabasePublicConfig() {
    if (window.ArtSoulPublicConfigData) {
        return window.ArtSoulPublicConfigData;
    }

    if (!supabaseSingleton.configPromise) {
        const started = window.ArtSoulPrefetch?.take?.('/api/public/config');
        const request = (started || fetch('/api/public/config', {
            method: 'GET',
            credentials: 'omit'
        })).then(async response => {
            const text = await response.text();
            const data = text ? JSON.parse(text) : {};
            if (!response.ok) {
                throw new Error(data.message || data.error || 'Public Supabase configuration unavailable');
            }
            if (!data.supabaseUrl || !data.supabaseAnonKey) {
                throw new Error('Public Supabase configuration is incomplete');
            }
            window.ArtSoulPublicConfigData = data;
            window.SUPABASE_ANON_KEY = data.supabaseAnonKey;
            return data;
        }).catch(error => {
            if (supabaseSingleton.configPromise === request) supabaseSingleton.configPromise = null;
            throw error;
        });
        supabaseSingleton.configPromise = request;
    }

    return supabaseSingleton.configPromise;
}

// Export for OAuth integration and direct Supabase clients.
window.ArtSoulPublicConfig = window.ArtSoulPublicConfig || {};
window.ArtSoulPublicConfig.load = loadSupabasePublicConfig;

// Security: URL validation
const ALLOWED_STORAGE_DOMAIN = 'bexigvqrunomwtjsxlej.supabase.co';

function isValidStorageUrl(url) {
    const check = window.ArtSoulStorageImage?.isValidStorageUrl;
    if (typeof check === 'function') return check(url);
    if (!url || typeof url !== 'string') return false;
    try {
        return new URL(url).hostname === ALLOWED_STORAGE_DOMAIN;
    } catch {
        return false;
    }
}

// The sizing itself lives in storage-image.js, a plain script loaded before
// every consumer. It used to live here, and avatar-dropdown.js - a classic
// deferred script that paints the account button roughly three seconds before
// this module executes - called it when it did not exist yet and silently fell
// back to the upload itself.
//
// Presentation only: the original URL is what stays stored, projected and
// linked. This returns a display copy and never replaces the source of truth.
function storageRenderUrl(url, size, quality = 70) {
    const sizer = window.ArtSoulStorageImage?.sized;
    return typeof sizer === 'function' ? sizer(url, size, quality) : url;
}

function sanitizeText(text) {
    if (!text || typeof text !== 'string') return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

const GENERATED_PROFILE_USERNAME = /^User[0-9a-fA-F]{4,6}$/;

function shortWalletAddress(address) {
    const walletAddress = (address || '').toString().trim();
    if (!walletAddress) return '';
    if (walletAddress.length <= 12) return walletAddress;
    return `${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}`;
}

function isGeneratedProfileUsername(username) {
    const value = (username || '').toString().trim();
    return !value || GENERATED_PROFILE_USERNAME.test(value);
}

function displayName(profile = {}, address = '') {
    const username = (profile?.username || '').toString().trim();
    if (username && !isGeneratedProfileUsername(username)) {
        return username;
    }

    return shortWalletAddress(profile?.wallet_address || address);
}

function avatarUrl(profile = {}, fallbackUrl = '') {
    return profile?.avatar_url || fallbackUrl || '';
}

// Export security functions
window.ArtSoulSecurity = {
    isValidStorageUrl,
    sanitizeText,
    storageRenderUrl
};

window.ArtSoulProfileDisplay = {
    displayName,
    avatarUrl,
    shortWalletAddress,
    isGeneratedProfileUsername
};

// Initialize Supabase client with auth support
let supabaseClient = supabaseSingleton.client;

async function initSupabase() {
    if (supabaseSingleton.client) {
        supabaseClient = supabaseSingleton.client;
        return supabaseClient;
    }

    if (!supabaseSingleton.initPromise) {
        supabaseSingleton.initPromise = (async () => {
            const config = await loadSupabasePublicConfig();

            // Import Supabase once for the whole page. Auth and data APIs share
            // this exact GoTrueClient instance through ArtSoulSupabaseSingleton.
            const { createClient } = await import('./scripts/browser-sdks/supabase.mjs');
            const client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
                auth: {
                    autoRefreshToken: true,
                    persistSession: true,
                    detectSessionInUrl: true
                }
            });

            supabaseSingleton.client = client;
            if (!supabaseSingleton.initLogged) {
                supabaseSingleton.initLogged = true;
                console.log(' Supabase initialized with auth support');
            }
            return client;
        })().catch((error) => {
            supabaseSingleton.initPromise = null;
            throw error;
        });
    }

    supabaseClient = await supabaseSingleton.initPromise;
    return supabaseClient;
}

function currentChainId() {
    const chainId =
        window.currentChainId ||
        window.ArtSoulContracts?.chainId ||
        window.ArtSoulContracts?.provider?._network?.chainId ||
        84532;
    return Number(chainId) || 84532;
}

async function backendWrite(path, body, method = 'POST', headers = {}, options = {}) {
    const response = await fetch(path, {
        method,
        credentials: 'include',
        signal: options.signal,
        headers: {
            'Content-Type': 'application/json',
            ...headers
        },
        body: JSON.stringify(body || {})
    });

    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
        const error = new Error(data.message || data.error || 'Backend write failed');
        error.status = response.status;
        error.code = data.error;
        error.reason = data.reason;
        error.stage = data.stage;
        throw error;
    }
    return data;
}

function disabledLegacyWrite(action) {
    throw new Error(`${action} is disabled for public testnet. Contract events and v41 indexer projections are the source of truth.`);
}

function buildQuery(params = {}) {
    const search = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            search.set(key, value);
        }
    });
    const query = search.toString();
    return query ? `?${query}` : '';
}

async function backendRead(path) {
    // data-prefetch.js may already have this request in flight from <head>,
    // issued before these modules finished executing. It is handed over once
    // and then forgotten, so this is a head start and never a cache.
    const started = window.ArtSoulPrefetch?.take?.(path);
    const response = started ? await started : await fetch(path, {
        method: 'GET',
        credentials: 'include'
    });

    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
        const error = new Error(data.message || data.error || 'Backend read failed');
        error.status = response.status;
        throw error;
    }
    return data;
}

// Receipt-backed UI bridge, never authorization or indexer history. Records
// are scoped to one artwork/chain, bounded, and expire after the cache window.
const RESALE_SYNC_KEY = 'artsoul_confirmed_resales_v1';
let confirmedResaleMemory = [];
function confirmedResaleUpdates() {
    let stored = [];
    try { stored = JSON.parse(window.localStorage.getItem(RESALE_SYNC_KEY) || '[]'); } catch { /* memory fallback */ }
    const latest = new Map();
    for (const item of [...(Array.isArray(stored) ? stored : []), ...confirmedResaleMemory]) {
        if (!item || item.chain_id !== 84532 || !/^[1-9][0-9]{0,77}$/.test(item.artwork_id) ||
            !/^[1-9][0-9]{0,77}$/.test(item.token_id) || !/^0x[0-9a-f]{40}$/i.test(item.seller) ||
            !/^0x[0-9a-f]{64}$/i.test(item.transaction_hash) || typeof item.active !== 'boolean' ||
            !Number.isSafeInteger(item.block_number) || item.block_number <= 0 ||
            !Number.isSafeInteger(item.transaction_index) || item.transaction_index < 0 ||
            !/^\d{1,60}(?:\.\d{1,18})?$/.test(item.price) || (item.active && Number(item.price) <= 0) ||
            !Number.isFinite(item.confirmed_at) || item.confirmed_at > Date.now() || Date.now() - item.confirmed_at >= 120000) continue;
        const key = `${item.chain_id}:${item.artwork_id}`;
        const prior = latest.get(key);
        if (!prior || item.block_number > prior.block_number ||
            (item.block_number === prior.block_number && item.transaction_index >= prior.transaction_index)) latest.set(key, item);
    }
    confirmedResaleMemory = [...latest.values()].slice(-20);
    return confirmedResaleMemory;
}

function recordConfirmedResale(record) {
    confirmedResaleMemory = [...confirmedResaleUpdates(), { ...record, confirmed_at: Date.now() }];
    const valid = confirmedResaleUpdates();
    try { window.localStorage.setItem(RESALE_SYNC_KEY, JSON.stringify(valid)); } catch { /* memory fallback */ }
    window.dispatchEvent(new CustomEvent('artsoul:resale-confirmed'));
}

function applyConfirmedResaleUpdate(row) {
    if (hasArtworkIssuer(row)) return row;
    const update = confirmedResaleUpdates().find(item => item.chain_id === Number(row.chain_id) &&
        item.artwork_id === String(row.artwork_id || row.blockchain_id) && item.token_id === String(row.token_id));
    const authority = update?.active ? row.current_owner_address : (row.resale_seller || row.current_owner_address);
    if (!update || !row.minted || String(authority).toLowerCase() !== update.seller.toLowerCase() ||
        Number(row.resale_updated_block || 0) >= update.block_number) return row;
    // The API does not expose transaction order within a block. An indexed
    // observation at this block wins, including a later relist or cancellation.
    // Never change ownership, floor, metadata, moderation or provenance from browser storage.
    return { ...row, status: update.active ? 'for_sale' : 'sold', sale_price: update.active ? update.price : '0', resale_seller: update.seller, pending_resale_sync: true };
}

const AUCTION_SYNC_KEY = 'artsoul_confirmed_auctions_v1';
const AUCTION_SYNC_TTL = 10 * 60 * 1000;
let confirmedAuctionMemory = [];
function compareAuctionUpdates(left, right) {
    const blockOrder = left.block_number - right.block_number;
    if (blockOrder) return blockOrder;
    const auctionOrder = BigInt(left.auction_id) - BigInt(right.auction_id);
    if (auctionOrder) return auctionOrder > 0n ? 1 : -1;
    const rank = {created: 1, ended: 2, defaulted: 3, settled: 4};
    return rank[left.kind] - rank[right.kind];
}
function confirmedAuctionUpdates() {
    let candidates = confirmedAuctionMemory;
    try {
        const stored = JSON.parse(window.localStorage.getItem(AUCTION_SYNC_KEY) || '[]');
        if (Array.isArray(stored)) candidates = [...stored, ...confirmedAuctionMemory];
    } catch { /* Storage may be unavailable; retain this page's receipts. */ }
    const valid = candidates.filter(item => item && item.chain_id === 84532 &&
        /^\d{1,78}$/.test(item.artwork_id) && /^\d{1,78}$/.test(item.auction_id) &&
        /^0x[0-9a-f]{64}$/i.test(item.transaction_hash) &&
        Number.isSafeInteger(item.block_number) && item.block_number > 0 &&
        item.confirmed_at <= Date.now() && Date.now() - item.confirmed_at < AUCTION_SYNC_TTL &&
        ['created', 'ended', 'defaulted', 'settled'].includes(item.kind));
    const latest = new Map();
    for (const item of valid) {
        const key = `${item.chain_id}:${item.artwork_id}`;
        if (!latest.has(key) || compareAuctionUpdates(item, latest.get(key)) > 0) latest.set(key, item);
    }
    confirmedAuctionMemory = [...latest.values()].slice(-20);
    return confirmedAuctionMemory;
}

function recordConfirmedAuction(record) {
    const item = {...record, confirmed_at: Date.now()};
    const key = row => `${row.chain_id}:${row.artwork_id}`;
    const updates = confirmedAuctionUpdates();
    const prior = updates.find(row => key(row) === key(item));
    if (prior && compareAuctionUpdates(prior, item) >= 0) return;
    confirmedAuctionMemory = [...updates.filter(row => key(row) !== key(item)), item].slice(-20);
    try { window.localStorage.setItem(AUCTION_SYNC_KEY, JSON.stringify(confirmedAuctionMemory)); } catch { /* memory fallback */ }
    window.dispatchEvent(new CustomEvent('artsoul:auction-confirmed', {detail: item}));
}

function applyConfirmedAuctionUpdate(row) {
    if (hasArtworkIssuer(row)) return row;
    row = applyConfirmedResaleUpdate(row);
    const update = confirmedAuctionUpdates().find(item => String(item.artwork_id) === String(row.artwork_id || row.blockchain_id) && item.chain_id === Number(row.chain_id));
    if (!update) return row;
    const indexedId = BigInt(row.auction_id || row.active_auction_id || 0);
    const confirmedId = BigInt(update.auction_id);
    if (indexedId > confirmedId) return row;
    const status = String(row.status || '').toLowerCase();
    // Indexed mint/ownership and later resale always supersede the receipt bridge.
    if (update.kind === 'settled' && ['sold', 'for_sale'].includes(status) && row.minted === true) return row;
    if (indexedId === confirmedId && (
        (update.kind === 'created' && ['auction', 'awaiting_end', 'settlement_pending', 'ended_no_bids', 'defaulted', 'sold', 'for_sale'].includes(status)) ||
        (update.kind === 'ended' && ['settlement_pending', 'ended_no_bids', 'defaulted', 'sold', 'for_sale'].includes(status)) ||
        (update.kind === 'defaulted' && ['defaulted', 'sold', 'for_sale'].includes(status))
    )) return row;
    const patch = update.patch || {};
    // Never take ownership, floor, metadata, eligibility or arbitrary keys from
    // browser storage. Every transaction still checks current chain state.
    const allowed = update.kind === 'created'
        ? {status: 'auction', active_auction_id: update.auction_id, start_price: patch.start_price, auction_end_time: patch.auction_end_time, current_bid: '0', highest_bid: '0', current_bidder: null, bids: []}
        : update.kind === 'settled'
            ? {status: 'sold', active_auction_id: '', settlement_deadline: null}
            : {status: update.kind === 'defaulted' ? 'defaulted' : (patch.has_winner === true ? 'settlement_pending' : 'ended_no_bids'), active_auction_id: patch.has_winner === true ? update.auction_id : '', settlement_deadline: patch.settlement_deadline};
    return {...row, ...allowed, auction_id: update.auction_id, pending_auction_sync: true};
}

async function applyConfirmedAuctionUpdates(rows, options = {}, suppressedIds = []) {
    const suppressed = new Set(suppressedIds);
    let result = rows.map(applyConfirmedAuctionUpdate);
    const updates = [...confirmedAuctionUpdates(), ...confirmedResaleUpdates()].filter(item =>
        !suppressed.has(`v41:${item.chain_id}:${item.artwork_id}`) &&
        !rows.some(row => hasArtworkIssuer(row) && Number(row.chain_id) === item.chain_id && String(row.artwork_id) === item.artwork_id) &&
        (!options.chain_id || Number(options.chain_id) === item.chain_id) &&
        (!options.id || options.id === `v41:${item.chain_id}:${item.artwork_id}` || String(options.id) === item.artwork_id) &&
        (!options.artwork_id || String(options.artwork_id) === item.artwork_id)
    ).slice(-4);
    await Promise.all(updates.map(async item => {
        try {
            const fresh = await backendRead(`/api/public/artworks${buildQuery({chain_id: item.chain_id, artwork_id: item.artwork_id, fresh: '1', limit: 1})}`);
            if (Array.isArray(fresh.suppressed_artwork_ids)) fresh.suppressed_artwork_ids.forEach(id => suppressed.add(id));
            const raw = fresh.data?.[0];
            if (!raw || hasArtworkIssuer(raw)) return;
            const row = applyConfirmedAuctionUpdate(raw);
            const index = result.findIndex(existing => existing.id === row.id);
            if (index >= 0) {
                const existing = result[index];
                const oldId = BigInt(existing.auction_id || 0);
                const newId = BigInt(row.auction_id || 0);
                const rank = {auction: 1, awaiting_end: 1, settlement_pending: 2, ended_no_bids: 3, defaulted: 3, sold: 4, for_sale: 4};
                if (newId > oldId || (newId === oldId && (rank[row.status] || 0) >= (rank[existing.status] || 0))) result[index] = row;
            }
            else if ((!options.creator || String(row.creator || row.creator_id).toLowerCase() === String(options.creator).toLowerCase()) &&
                (!options.owner || String(row.current_owner_address).toLowerCase() === String(options.owner).toLowerCase())) result.push(row);
        } catch { /* The confirmed bridge remains visible during a read outage. */ }
    }));
    if (options.view === 'auctions') result = result.filter(row => row.status === 'auction');
    if (options.view === 'marketplace') result = result.filter(row => row.status === 'for_sale');
    if (options.view === 'collections') result = [];
    result = result.filter(row => !suppressed.has(row.id)).map(applyConfirmedAuctionUpdate);
    result.suppressed_artwork_ids = [...suppressed];
    return result;
}

window.addEventListener('storage', event => {
    if (event.key === AUCTION_SYNC_KEY) window.dispatchEvent(new CustomEvent('artsoul:auction-confirmed'));
    if (event.key === RESALE_SYNC_KEY) window.dispatchEvent(new CustomEvent('artsoul:resale-confirmed'));
});

async function getPublicProjectionArtworks(options = {}, throwOnUnavailable = false) {
    try {
        const result = await backendRead(`/api/public/artworks${buildQuery(options)}`);
        const suppressed = Array.isArray(result.suppressed_artwork_ids)
            ? result.suppressed_artwork_ids
            : [];
        let rows;
        if (hasArtworkIssuer(options)) {
            const core = provenanceAddress(options.core_address), nft = provenanceAddress(options.nft_address);
            const id = String(options.artwork_id);
            if (!core || !nft || core === nft || Number(options.chain_id) !== 84532 || !/^[1-9][0-9]{0,77}$/.test(id) ||
                BigInt(id) >= 2n ** 256n || result.success !== true || !Array.isArray(result.data) || result.data.length > 1 ||
                result.data.some(row => row?.id !== `v41:84532:${id}` || row.chain_id !== 84532 || row.artwork_id !== id ||
                    provenanceAddress(row.core_address) !== core || provenanceAddress(row.nft_address) !== nft ||
                    !/^0x[0-9a-f]{64}$/i.test(row.transaction_hash) || !Number.isSafeInteger(row.block_number) || row.block_number < 1 ||
                    !Number.isSafeInteger(row.registration_log_index) || row.registration_log_index < 0)) {
                throw new Error('Artwork registration could not be verified for this contract pair.');
            }
            rows = result.data;
            rows.suppressed_artwork_ids = suppressed;
        } else if (result.active_catalog) {
            const scope = result.active_catalog;
            const selected = window.ARTSOUL_CONTRACTS?.baseSepolia;
            if (result.success !== true || scope.chain_id !== 84532 ||
                !provenanceAddress(scope.core_address) || !provenanceAddress(scope.nft_address) ||
                scope.core_address === scope.nft_address ||
                (selected && (selected.chainId !== scope.chain_id || provenanceAddress(selected.core) !== scope.core_address ||
                    provenanceAddress(selected.nft) !== scope.nft_address)) ||
                !Array.isArray(result.data) || result.data.some(row => row?.chain_id !== scope.chain_id ||
                    row.core_address !== scope.core_address || row.nft_address !== scope.nft_address || row.moderation_hidden === true)) {
                throw new Error('Artwork catalog does not match the selected contracts.');
            }
            rows = result.data;
            rows.active_catalog = scope;
            rows.suppressed_artwork_ids = suppressed;
        } else {
            if (typeof __ARTSOUL_ACTIVE_ORDINARY_CATALOG__ !== 'undefined' && __ARTSOUL_ACTIVE_ORDINARY_CATALOG__ &&
                options.view !== 'archive' && !options.artwork_id && !options.id) {
                throw new Error('The active artwork catalog is unavailable.');
            }
            rows = await applyConfirmedAuctionUpdates(Array.isArray(result.data) ? result.data : [], options, suppressed);
        }
        rows.public_metrics = result.public_metrics || null;
        if (result.receipt_catalog?.chain_id === 84532 && provenanceAddress(result.receipt_catalog.core_address) &&
            provenanceAddress(result.receipt_catalog.nft_address) && result.receipt_catalog.core_address !== result.receipt_catalog.nft_address) {
            rows.receipt_catalog = result.receipt_catalog;
        }
        if (result.creator_page) rows.creator_page = result.creator_page;
        return rows;
    } catch (error) {
        console.warn('[ArtSoulDB] V4.1 projection feed unavailable:', error.message);
        if (throwOnUnavailable) {
            const unavailable = new Error('Artwork data is temporarily unavailable. Please retry.');
            unavailable.code = 'ARTWORK_READ_UNAVAILABLE';
            throw unavailable;
        }
        return [];
    }
}

async function getLiveAuctionActivity({ chain_id, auction_id, after_block, after_log } = {}) {
    if (!auction_id) return null;

    try {
        return await backendRead(`/api/public/auction-live${buildQuery({
            chain_id: chain_id || currentChainId(),
            auction_id,
            after_block,
            after_log
        })}`);
    } catch (error) {
        console.warn('[ArtSoulDB] Live auction feed unavailable:', error.message);
        return null;
    }
}

function provenanceAddress(value) {
    return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value)
        ? value.toLowerCase() : null;
}

function hasArtworkIssuer(value) {
    return value != null && (Object.hasOwn(value, 'core_address') || Object.hasOwn(value, 'nft_address'));
}

async function getOrdinaryRegistrationPage(issuer, before) {
    const result = await backendRead('/api/public/artworks' + buildQuery({ view: 'registration_receipts', before_artwork_id: before }));
    const validId = id => typeof id === 'string' && /^[1-9]\d{0,77}$/.test(id) && BigInt(id) < 2n ** 256n;
    if (result.success !== true || result.source !== 'ordinary_artwork_receipts' || !Array.isArray(result.data) ||
        result.data.length > 6 || (result.next_before_artwork_id !== null &&
        (!validId(result.next_before_artwork_id) || result.next_before_artwork_id !== result.data.at(-1)?.artwork_id))) {
        throw new Error('Registration page could not be verified.');
    }
    let previous = before;
    for (const row of result.data) {
        if (row.chain_id !== issuer.chain_id || row.core_address !== issuer.core_address || row.nft_address !== issuer.nft_address ||
            !validId(row.artwork_id) || (previous && BigInt(previous) <= BigInt(row.artwork_id)) ||
            row.id !== `v41:${issuer.chain_id}:${row.artwork_id}` || !window.ArtSoulArtworkUrl.artworkPath(row.id, row)) {
            throw new Error('Registration does not match the selected contracts.');
        }
        previous = row.artwork_id;
    }
    return result;
}

async function getArtworkProvenance(artwork = {}) {
    const { chain_id, artwork_id } = artwork;
    if (!chain_id || !artwork_id) return null;

    const query = { chain_id, artwork_id };
    const scoped = hasArtworkIssuer(artwork);
    if (scoped) {
        query.core_address = provenanceAddress(artwork.core_address);
        query.nft_address = provenanceAddress(artwork.nft_address);
        if (!query.core_address || !query.nft_address || query.core_address === query.nft_address ||
            (typeof artwork_id !== 'string' && !Number.isSafeInteger(artwork_id)) ||
            !/^[1-9][0-9]{0,77}$/.test(artwork_id) || BigInt(artwork_id) >= 2n ** 256n) return null;
    }
    try {
        const history = await backendRead(`/api/public/artwork-provenance${buildQuery(query)}`);
        if (scoped && (history?.success !== true || !Array.isArray(history.events) || typeof history.complete !== 'boolean' ||
            history.chain_id !== Number(chain_id) || history.artwork_id !== String(artwork_id) ||
            provenanceAddress(history.core_address) !== query.core_address ||
            provenanceAddress(history.nft_address) !== query.nft_address)) return null;
        if (scoped && Object.hasOwn(artwork, 'registration_log_index')) {
            const registrations = history.events.filter(event => event?.type === 'artwork_registered');
            if (registrations.length !== 1 || registrations[0].transaction_hash !== artwork.transaction_hash ||
                registrations[0].block_number !== artwork.block_number || registrations[0].log_index !== artwork.registration_log_index) return null;
        }
        return history;
    } catch (error) {
        console.warn('[ArtSoulDB] Provenance timeline unavailable:', error.message);
        return null;
    }
}

async function getPublicProjectionArtwork(idOrOptions) {
    const options = typeof idOrOptions === 'string'
        ? { id: idOrOptions, limit: 1 }
        : { ...(idOrOptions || {}), limit: 1 };
    const rows = await getPublicProjectionArtworks(options, true);
    const exactId = options.id || `v41:${options.chain_id}:${options.artwork_id}`;
    if (!rows.length && rows.suppressed_artwork_ids?.includes(exactId)) {
        // A successful moderation-filtered read is not an indexer delay. Keep
        // the existing public suppression boundary and disclose no reason.
        const error = new Error('This artwork is currently unavailable.');
        error.code = 'ARTWORK_UNAVAILABLE';
        throw error;
    }
    return rows[0] || null;
}

// Profile Functions
const profileReadCache = new Map();
const profileReadRequests = new Map();
const PROFILE_READ_CACHE_MS = 15000;

function invalidateProfileCache(walletAddress) {
    const key = String(walletAddress || '').toLowerCase();
    profileReadCache.delete(key);
    profileReadRequests.delete(key);
}

async function createProfile(walletAddress, profileData) {
    return updateProfile(walletAddress, profileData);
}

async function getProfile(walletAddress) {
    // CRITICAL: Normalize wallet address to lowercase for consistent identity
    const normalizedAddress = walletAddress.toLowerCase();
    const cached = profileReadCache.get(normalizedAddress);
    if (cached && Date.now() - cached.timestamp < PROFILE_READ_CACHE_MS) {
        return cached.data;
    }
    if (profileReadRequests.has(normalizedAddress)) {
        return profileReadRequests.get(normalizedAddress);
    }

    const request = (async () => {
        const result = await backendRead(
            `/api/public/profile?address=${encodeURIComponent(normalizedAddress)}`
        );
        const profile = result.profile || null;
        if (profileReadRequests.get(normalizedAddress) === request) {
            profileReadCache.set(normalizedAddress, { data: profile, timestamp: Date.now() });
        }
        return profile;
    })().finally(() => {
        if (profileReadRequests.get(normalizedAddress) === request) profileReadRequests.delete(normalizedAddress);
    });

    profileReadRequests.set(normalizedAddress, request);
    return request;
}

async function updateProfile(walletAddress, updates) {
    if (typeof walletAddress !== 'string' || !/^0x[0-9a-f]{40}$/i.test(walletAddress)) {
        throw new Error('Connect wallet before saving profile');
    }

    const intendedWallet = walletAddress.toLowerCase();
    const result = await backendWrite('/api/profile', updates, 'PUT', { 'X-ArtSoul-Wallet': intendedWallet });
    if (typeof result?.profile?.wallet_address !== 'string' || result.profile.wallet_address.toLowerCase() !== intendedWallet) {
        throw new Error('The saved profile does not match this wallet. Reload your profile before trying again.');
    }
    invalidateProfileCache(intendedWallet);
    profileReadCache.set(intendedWallet, {
        data: result.profile,
        timestamp: Date.now()
    });
    return result.profile;
}

// Artwork Functions
async function hydrateLegacyPublicProfiles(value) {
    if (Array.isArray(value)) return Promise.all(value.map(hydrateLegacyPublicProfiles));
    if (!value || typeof value !== 'object') return value;
    const result = { ...value };
    await Promise.all(['creator', 'winner', 'bidder'].map(async role => {
        const keys = [role, `${role}_address`, `${role}_id`];
        if (!keys.some(key => Object.hasOwn(value, key))) return;
        const wallet = keys.map(key => value[key]).find(address =>
            typeof address === 'string' && /^0x[0-9a-f]{40}$/i.test(address));
        // Legacy UUIDs are not wallet identities. Never query the raw profiles
        // table or infer a wallet from an old embedded public-name snapshot.
        result[role] = wallet ? await getProfile(wallet) : null;
    }));
    for (const key of ['artwork', 'auctions', 'bids']) {
        if (Object.hasOwn(value, key)) result[key] = await hydrateLegacyPublicProfiles(value[key]);
    }
    return result;
}

async function createArtwork(artworkData) {
    disabledLegacyWrite('Legacy artwork creation');
}

async function getArtworks(filters = {}) {
    if (filters.publicTestnet !== false) {
        return getPublicProjectionArtworks({
            limit: filters.limit || 200,
            chain_id: filters.chain_id,
            view: filters.view,
            creator: filters.creator || filters.creator_id
        }, true);
    }

    const supabase = await initSupabase();

    let query = supabase
        .from('artworks')
        .select('*')
        .order('created_at', { ascending: false });

    if (filters.creator_id) {
        query = query.eq('creator_id', filters.creator_id);
    }

    if (filters.file_type) {
        query = query.eq('file_type', filters.file_type);
    }

    const { data, error } = await query;

    if (error) {
        console.error('Error fetching artworks:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

async function getAllArtworks() {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('artworks')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching all artworks:', error);
        throw error;
    }

    return data;
}

async function getArtwork(artworkId, issuer) {
    if (issuer) {
        const match = /^v41:84532:([1-9][0-9]{0,77})$/.exec(artworkId);
        const core = provenanceAddress(issuer.core_address), nft = provenanceAddress(issuer.nft_address);
        if (!match || BigInt(match[1]) >= 2n ** 256n || !core || !nft || core === nft) {
            throw new Error('This artwork link is incomplete. Check the artwork number and both contract addresses.');
        }
        const row = await getPublicProjectionArtwork({ chain_id: 84532, artwork_id: match[1], core_address: core, nft_address: nft });
        if (!row) throw new Error('This artwork is unavailable for the selected contracts.');
        return row;
    }
    if (String(artworkId || '').startsWith('v41:')) {
        const projectionArtwork = await getPublicProjectionArtwork(artworkId);
        if (projectionArtwork) {
            return projectionArtwork;
        }

        const error = new Error('V4.1 artwork is waiting for indexer projection');
        error.code = 'V41_ARTWORK_NOT_INDEXED';
        error.artwork_id = artworkId;
        throw error;
    }

    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('artworks')
        .select('*, auctions(*)')
        .eq('id', artworkId)
        .single();

    if (error) {
        console.error('Error fetching artwork:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

async function getArtworksByCreator(creatorId) {
    // buildQuery drops empty values, so a missing creator does not narrow this
    // read - it widens it to every artwork on the platform, which the caller
    // then shows as that creator's own work. Refuse instead of guessing.
    if (!creatorId) {
        throw new Error('A creator id is required to read a creator\'s artworks');
    }

    if (typeof creatorId === 'string' && /^0x[0-9a-f]{40}$/i.test(creatorId)) {
        return getPublicProjectionArtworks({ creator: creatorId, limit: 200 }, true);
    }

    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('artworks')
        .select('*')
        .eq('creator_id', creatorId)
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching creator artworks:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

async function getArtworksByOwner(ownerAddress) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('artworks')
        .select('*')
        .eq('owner_address', ownerAddress)
        .neq('creator_id', ownerAddress)
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching owned artworks:', error);
        // Return empty array if owner_address column doesn't exist yet
        if (error.code === '42703') {
            console.warn('owner_address column not found - run supabase-ownership-migration.sql');
            return [];
        }
        throw error;
    }

    return hydrateLegacyPublicProfiles(data || []);
}

async function updateArtwork(artworkId, updates) {
    disabledLegacyWrite('Legacy artwork update');
}

async function deleteArtwork(artworkId) {
    disabledLegacyWrite('Legacy artwork deletion');
}

// Storage Functions
async function uploadSignedBlob({ blob, fileName, contentType, size, kind = 'media', wallet, signal }) {
    const signedUpload = await backendWrite('/api/upload/file', {
        kind,
        file_name: fileName || 'upload.bin',
        content_type: contentType,
        size
    }, 'POST', wallet ? { 'X-ArtSoul-Wallet': wallet } : {}, { signal });
    return uploadIssuedBlob({ blob, fileName, signedUpload, signal });
}

async function uploadIssuedBlob({ blob, fileName, signedUpload, signal }) {
    if (!signedUpload?.signed_upload_url || !signedUpload?.public_url) {
        throw new Error('Upload authorization failed');
    }

    const formData = new FormData();
    formData.append('cacheControl', '3600');
    formData.append('', blob, fileName || 'upload.bin');

    const response = await fetch(signedUpload.signed_upload_url, {
        method: 'PUT',
        signal,
        headers: {
            'x-upsert': 'false'
        },
        body: formData
    });

    if (!response.ok) {
        let message = 'Storage upload failed';
        try {
            const data = await response.json();
            message = data.message || data.error || message;
        } catch {
            message = await response.text() || message;
        }
        throw new Error(message);
    }

    return signedUpload;
}

function requestPublication(body, wallet) {
    return backendWrite('/api/upload/publication', body, 'POST', { 'X-ArtSoul-Wallet': wallet },
        { signal: AbortSignal.timeout(30000) });
}

async function uploadFile(file, fileName) {
    if (!file || !(file instanceof File)) {
        throw new Error('A valid file is required');
    }

    const signedUpload = await uploadSignedBlob({
        blob: file,
        fileName: fileName || file.name,
        contentType: file.type,
        size: file.size,
        kind: 'media'
    });

    return signedUpload.public_url;
}

async function uploadMetadata(metadata, fileName = 'metadata.json') {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        throw new Error('A valid metadata object is required');
    }

    const json = JSON.stringify(metadata);
    const blob = new Blob([json], { type: 'application/json' });
    const signedUpload = await uploadSignedBlob({
        blob,
        fileName,
        contentType: 'application/json',
        size: blob.size,
        kind: 'metadata'
    });

    return {
        url: signedUpload.public_url,
        path: signedUpload.path,
        size: blob.size,
        content_type: 'application/json'
    };
}

// Auction Functions
async function createAuction(artworkId) {
    disabledLegacyWrite('Legacy auction creation');
}

async function getActiveAuctions() {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('auctions')
        .select(`
            *,
            artwork:artworks(*),
            bids(count)
        `)
        .eq('status', 'active')
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching auctions:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

function projectionAuctionState(status) {
    const normalized = String(status || '').toLowerCase();
    if (normalized === 'settlement_pending') return 'WAITING_PAYMENT';
    if (normalized === 'auction') return 'ACTIVE';
    if (normalized === 'awaiting_end') return 'AWAITING_END';
    if (normalized === 'sold') return 'SETTLED';
    if (normalized === 'defaulted') return 'DEFAULTED';
    return normalized ? normalized.toUpperCase() : 'UNKNOWN';
}

async function getAuctions(options = {}) {
    const artworks = await getPublicProjectionArtworks({
        limit: options.limit || 200,
        chain_id: options.chain_id
    });

    return artworks
        .filter(artwork => artwork.auction_id)
        .map(artwork => ({
            id: artwork.auction_id,
            auction_id: artwork.auction_id,
            artwork_id: artwork.id,
            blockchain_artwork_id: artwork.blockchain_id,
            chain_id: artwork.chain_id,
            state: projectionAuctionState(artwork.status),
            status: artwork.status,
            highestBidder: artwork.auction_winner_address || artwork.current_bidder || null,
            highest_bidder: artwork.auction_winner_address || artwork.current_bidder || null,
            current_bid: artwork.current_bid,
            settlement_deadline: artwork.settlement_deadline,
            artwork
        }));
}

async function getAuction(auctionId) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('auctions')
        .select(`
            *,
            artwork:artworks(*),
            bids(*)
        `)
        .eq('id', auctionId)
        .single();

    if (error) {
        console.error('Error fetching auction:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

async function endAuction(auctionId) {
    disabledLegacyWrite('Legacy auction status update');
}

// Bid Functions
async function placeBid(auctionId, bidderId, amount, maxLimit = null) {
    disabledLegacyWrite('Legacy bid write');
}

async function getAuctionBids(auctionId) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('bids')
        .select('*')
        .eq('auction_id', auctionId)
        .order('amount', { ascending: false });

    if (error) {
        console.error('Error fetching bids:', error);
        throw error;
    }

    return hydrateLegacyPublicProfiles(data);
}

async function getUserBid(auctionId, bidderId) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('bids')
        .select('*')
        .eq('auction_id', auctionId)
        .eq('bidder_id', bidderId)
        .single();

    if (error && error.code !== 'PGRST116') {
        console.error('Error fetching user bid:', error);
        throw error;
    }

    return data;
}

// Real-time subscriptions
function subscribeToAuction(auctionId, callback) {
    initSupabase().then(supabase => {
        const subscription = supabase
            .channel(`auction:${auctionId}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'bids',
                filter: `auction_id=eq.${auctionId}`
            }, callback)
            .subscribe();

        return subscription;
    });
}

// Voting Functions
async function saveVote(voteData) {
    // Simple like system - one wallet can vote once per artwork
    // Validate voter_address is Ethereum address
    const addressRegex = /^0x[a-fA-F0-9]{40}$/;
    if (!voteData.voter_address || !addressRegex.test(voteData.voter_address)) {
        throw new Error('Invalid voter address format');
    }

    const result = await backendWrite('/api/discovery/like', {
        chain_id: currentChainId(),
        artwork_id: voteData.artwork_id
    });

    if (result.alreadyRecorded) {
        return {
            artwork_id: voteData.artwork_id,
            voter_address: voteData.voter_address,
            vote_type: 'like',
            alreadyRecorded: true
        };
    }

    return result.vote;
}

async function saveDiscoverySignal(signalData) {
    return backendWrite('/api/discovery/signal', {
        chain_id: signalData.chain_id || currentChainId(),
        artwork_id: signalData.artwork_id,
        signal_type: signalData.signal_type
    });
}

async function getVotes(artworkId) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('votes')
        .select('*')
        .eq('artwork_id', artworkId);

    if (error) {
        console.error('Error getting votes:', error);
        throw error;
    }

    return data;
}

async function getUserVote(artworkId, voterAddress) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('votes')
        .select('*')
        .eq('artwork_id', artworkId)
        .eq('voter_address', voterAddress)
        .single();

    if (error && error.code !== 'PGRST116') {
        console.error('Error getting user vote:', error);
        throw error;
    }

    return data;
}

// Get vote count for an artwork
async function getVoteCount(artworkId) {
    const supabase = await initSupabase();

    const { count, error } = await supabase
        .from('votes')
        .select('*', { count: 'exact', head: true })
        .eq('artwork_id', artworkId);

    if (error) {
        console.error('Error getting vote count:', error);
        return 0;
    }

    return count || 0;
}

// Get artworks sorted by vote count
async function getArtworksByVotes(limit = null) {
    const projectionArtworks = await getPublicProjectionArtworks({
        limit: limit || 100
    });

    if (projectionArtworks.length > 0) {
        return projectionArtworks;
    }

    const supabase = await initSupabase();

    // Use LEFT JOIN with COUNT to get vote counts in a single query
    // This is much more efficient than N+1 queries
    const { data: artworks, error } = await supabase
        .from('artworks')
        .select(`
            *,
            votes:votes(count)
        `)
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching artworks with votes:', error);
        throw error;
    }

    // Transform the data to include vote_count
    const artworksWithVotes = artworks.map(artwork => ({
        ...artwork,
        vote_count: artwork.votes?.[0]?.count || 0
    }));

    // Sort by vote count (descending), then by created_at (ascending) for ties
    artworksWithVotes.sort((a, b) => {
        if (b.vote_count !== a.vote_count) {
            return b.vote_count - a.vote_count;
        }
        // If votes are equal, earlier created artwork comes first
        return new Date(a.created_at) - new Date(b.created_at);
    });

    // Return limited results if specified
    return limit ? artworksWithVotes.slice(0, limit) : artworksWithVotes;
}

// ============================================
// AUCTION V2 FUNCTIONS
// ============================================

/**
 * Save bid to bids_history table (for V2 deposit system)
 */
async function saveBidHistory(bidData) {
    disabledLegacyWrite('Legacy bid history write');
}

/**
 * Get bid history for an auction
 */
async function getBidHistory(auctionId) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('bids_history')
        .select('*')
        .eq('auction_id', auctionId)
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error getting bid history:', error);
        throw error;
    }

    return data;
}

/**
 * Update artwork with auction winner and floor price
 */
async function setAuctionWinner(artworkId, winnerAddress, floorPrice, winnerDeadline) {
    disabledLegacyWrite('Legacy auction winner update');
}

/**
 * Update artwork after winner purchase
 */
async function recordWinnerPurchase(artworkId, winnerAddress, tokenId) {
    disabledLegacyWrite('Legacy settlement projection update');
}

/**
 * Set artwork for direct sale
 */
async function setArtworkForSale(artworkId, salePrice) {
    disabledLegacyWrite('Legacy resale projection update');
}

/**
 * Record direct purchase
 */
async function recordDirectPurchase(artworkId, buyerAddress, tokenId) {
    disabledLegacyWrite('Legacy resale purchase projection update');
}

/**
 * Mark bid as refunded
 */
async function markBidRefunded(bidId) {
    disabledLegacyWrite('Legacy bid refund update');
}

// ============================================
// AI INTEGRATION FUNCTIONS
// ============================================

/**
 * Get recent sales for similar artworks (for AI valuation)
 */
async function getRecentSales({ fileType, days = 7, limit = 20 }) {
    const supabase = await initSupabase();

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const { data, error } = await supabase
        .from('artworks')
        .select('id, sale_price, updated_at')
        .eq('file_type', fileType)
        .eq('status', 'sold')
        .not('sale_price', 'is', null)
        .gte('updated_at', cutoffDate.toISOString())
        .order('updated_at', { ascending: false })
        .limit(limit);

    if (error) {
        console.error('Error getting recent sales:', error);
        return [];
    }

    return data || [];
}

/**
 * Get creator's sales history (for AI valuation)
 */
async function getCreatorSales(creatorAddress) {
    const supabase = await initSupabase();

    const { data, error } = await supabase
        .from('artworks')
        .select('id, sale_price, updated_at')
        .ilike('creator_id', creatorAddress)
        .eq('status', 'sold')
        .not('sale_price', 'is', null)
        .order('updated_at', { ascending: false });

    if (error) {
        console.error('Error getting creator sales:', error);
        return [];
    }

    return data || [];
}

/**
 * Update auction with AI data
 */
async function updateAuction(auctionId, updates) {
    disabledLegacyWrite('Legacy auction update');
}

// Export functions
window.ArtSoulDB = {
    invalidateProfileCache,
    recordConfirmedAuction,
    recordConfirmedResale,
    confirmedResaleUpdates,
    applyConfirmedAuctionUpdate,
    confirmedAuctionUpdates,
    initSupabase,
    displayName,
    avatarUrl,
    shortWalletAddress,
    isGeneratedProfileUsername,
    // Profiles
    createProfile,
    getProfile,
    updateProfile,
    // Artworks
    createArtwork,
    getPublicProjectionArtworks,
    getOrdinaryRegistrationPage,
    getPublicProjectionArtwork,
    getLiveAuctionActivity,
    getArtworkProvenance,
    getArtworks,
    getAllArtworks,
    getArtwork,
    getArtworksByCreator,
    getArtworksByOwner,
    updateArtwork,
    deleteArtwork,
    // Storage
    requestPublication,
    uploadIssuedBlob,
    uploadFile,
    uploadMetadata,
    // Auctions
    createAuction,
    getAuctions,
    getActiveAuctions,
    getAuction,
    updateAuction,
    endAuction,
    // Bids
    placeBid,
    getAuctionBids,
    getUserBid,
    // Voting
    saveVote,
    saveDiscoverySignal,
    getVotes,
    getUserVote,
    getVoteCount,
    getArtworksByVotes,
    // Real-time
    subscribeToAuction,
    // Auction V2
    saveBidHistory,
    getBidHistory,
    setAuctionWinner,
    recordWinnerPurchase,
    setArtworkForSale,
    recordDirectPurchase,
    markBidRefunded,
    // AI Integration
    getRecentSales,
    getCreatorSales
};

// Readiness signal. The shared header is a synchronous head script, so it can
// confirm a wallet before this module has evaluated. Announcing readiness
// exactly once — after the COMPLETE public API above is assigned — lets the
// header resolve the identity it deferred, without polling and without forcing
// a render-blocking Supabase script into every page head.
window.dispatchEvent(new CustomEvent('artsoul:db-ready'));

console.log('📦 ArtSoul Database Client loaded');
