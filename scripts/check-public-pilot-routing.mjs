import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { browserContractRelease } from './browser-contract-release.mjs';

const record = JSON.parse(await readFile(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url), 'utf8'));
const reviewedConfig = browserContractRelease(await readFile(new URL('../contracts-config.js', import.meta.url), 'utf8'), 'ordinary');
const sameAddress = (actual, expected) => typeof actual === 'string' && actual.toLowerCase() === expected;
const matchesPair = row => row?.chain_id === record.chainId && sameAddress(row.core_address, record.coreAddress) &&
    sameAddress(row.nft_address, record.nftAddress);

// Inspect only the checked-in, reviewed script. Never evaluate bytes received from the website.
function checkBrowserConfig(served, reviewedSource) {
    assert.equal(served.replaceAll('\r\n', '\n') === reviewedSource.replaceAll('\r\n', '\n'), true,
        'The published configuration differs from this checkout');
    const window = {};
    runInNewContext(reviewedSource, { window }, { timeout: 1000 });
    const { chainId, core, nft } = window.ARTSOUL_CONTRACTS.baseSepolia;
    assert.ok(matchesPair({ chain_id: chainId, core_address: core, nft_address: nft }),
        `The public configuration selects chain ${chainId}, Core ${core}, NFT ${nft}`);
}

function checkIndexer(data, now) {
    const state = data.indexer;
    assert.ok(data.success === true && data.source === 'issuer_indexer_status' &&
        matchesPair(data.scope) &&
        state?.chain_id === record.chainId && sameAddress(state.contract_address, record.coreAddress),
        'The response does not identify an indexer for the reviewed Core');
    const age = now - Date.parse(state.last_indexed_at);
    assert.ok(state.status === 'running' && state.liveness === 'healthy' && age >= 0 && age <= 120_000 &&
        state.finality === 'finalized' && /^0x[0-9a-f]{64}$/.test(state.finalized_block_hash) && !/^0x0+$/.test(state.finalized_block_hash) &&
        state.nft_through_block === state.last_confirmed_block && state.registration_through_block === state.last_confirmed_block &&
        Number.isSafeInteger(state.last_confirmed_block) &&
        state.last_confirmed_block >= record.blockNumber && Number.isSafeInteger(state.last_indexed_block) &&
        state.last_indexed_block === state.last_confirmed_block, 'The issuer checkpoint is stale or incomplete');
    const event = data.latest_core_event;
    assert.ok(sameAddress(event?.contract_address, record.coreAddress) && /^0x[0-9a-f]{64}$/.test(event.transaction_hash) &&
        !/^0x0+$/.test(event.transaction_hash) && Number.isSafeInteger(event.log_index) && event.log_index >= 0 && Number.isSafeInteger(event.block_number) &&
        event.block_number >= record.blockNumber && event.block_number <= state.last_confirmed_block,
        'No confirmed Core event covers the reviewed sale');
}

function checkCard(data) {
    const card = data.data?.[0], registration = record.registration;
    assert.ok(data.success === true && Array.isArray(data.data) && data.data.length === 1 && matchesPair(card) &&
        card.artwork_id === registration.artworkId && sameAddress(card.creator, registration.creator) &&
        card.transaction_hash === registration.transactionHash && Number(card.block_number) === registration.blockNumber &&
        Number(card.registration_log_index) === registration.logIndex &&
        card.token_id === record.mintBlockEvidence.tokenId && card.mint_transaction_hash === record.transactionHash,
        'The public card does not identify the reviewed registration and mint');
}

function checkHistory(data) {
    const registration = record.registration, minted = record.mintBlockEvidence;
    assert.ok(data.success === true && matchesPair(data) && data.artwork_id === registration.artworkId &&
        sameAddress(data.roles?.creator_address, registration.creator) &&
        sameAddress(data.roles.first_collector_address, minted.firstCollector) && Array.isArray(data.events),
        'The public history does not identify the reviewed artwork and First Collector');
    assert.equal(data.complete, true, 'The issuer history has incomplete lifecycle or transfer coverage');
    assert.ok(data.events.some(event => event.type === 'artwork_registered' &&
        event.transaction_hash === registration.transactionHash && event.block_number === registration.blockNumber &&
        event.log_index === registration.logIndex) && data.events.some(event => event.type === 'settlement_completed' &&
        event.transaction_hash === record.transactionHash && event.block_number === record.blockNumber && event.log_index === record.settlementLogIndex &&
        event.auction_id === record.auctionId && event.token_id === minted.tokenId &&
        sameAddress(event.first_collector_address, minted.firstCollector)), 'The timeline is missing a reviewed receipt');
}

async function checkGalleryJourney(base, request, read, activeCatalog) {
    const html = (await read('/gallery', 'text')).replace(/<!--[\s\S]*?-->/g, '');
    const entry = html.match(/<script\b[^>]*\ssrc=["'](\/(?:assets\/gallery-[\w-]+\.js|src\/entries\/gallery\.jsx)(?:\?[^"'#]*)?)["'][^>]*>/i);
    assert.ok(entry, 'The gallery route did not serve its page');
    const galleryScript = await read(entry[1], 'text');
    assert.ok(galleryScript.trim(), 'The gallery entry is empty');
    if (!activeCatalog) assert.ok(galleryScript.includes('receipt_catalog'),
        'The served gallery does not enable its registration view');

    // Exercise the same list validation, link builder and detail lookup as the
    // two pages. Only local, reviewed scripts execute. No wallet is connected.
    const window = { addEventListener() {}, dispatchEvent() {}, localStorage: { getItem: () => null } };
    const scripts = await Promise.all(['../src/ui/artwork-url.js', '../supabase-client.js'].map(file =>
        readFile(new URL(file, import.meta.url), 'utf8')));
    runInNewContext(scripts.join('\n'), { window, URLSearchParams, CustomEvent, fetch: path => {
        assert.equal(new URL(path, base).pathname, '/api/public/artworks');
        return request(path);
    } }, { timeout: 1000 });
    const db = window.ArtSoulDB, urls = window.ArtSoulArtworkUrl;
    const feed = await db.getPublicProjectionArtworks({ limit: 200 }, true);
    let row;
    if (activeCatalog) {
        assert.ok(feed.length, 'The default gallery feed has no visible work');
        const scopedCards = feed.filter(card => matchesPair(card) && card.moderation_hidden !== true &&
            card.id === `v41:${record.chainId}:${card.artwork_id}` && urls.artworkPath(card.id, card));
        assert.equal(scopedCards.length, feed.length,
            `Only ${scopedCards.length}/${feed.length} default gallery cards are visible and linked to the reviewed pair`);
        const signedWork = feed.filter(card => card.artwork_id === record.registration.artworkId);
        assert.equal(signedWork.length, 1, 'The signed work must appear once in the default gallery feed');
        [row] = signedWork;
        checkCard({ success: true, data: signedWork });
    } else {
        assert.ok(matchesPair(feed.receipt_catalog), 'The normal gallery does not advertise the reviewed registration catalog');
        const page = await db.getOrdinaryRegistrationPage(feed.receipt_catalog, null);
        row = page.data[0];
    }
    assert.ok(row, 'The gallery registration list has no visible work');
    const detailUrl = new URL(urls.artworkPath(row.id, row), base);
    const issuer = urls.currentArtworkIssuer(detailUrl);
    assert.ok(detailUrl.origin === base.origin && urls.currentArtworkId(detailUrl) === row.id &&
        matchesPair({ chain_id: row.chain_id, ...issuer }), 'The gallery link does not retain its issuing contracts');
    const detailPage = await read(detailUrl.pathname + detailUrl.search, 'text');
    assert.ok(detailPage.includes('data-artwork-static-skeleton'), 'The qualified link does not open the artwork page');
    const detail = await db.getArtwork(urls.currentArtworkId(detailUrl), issuer);
    const keys = ['id', 'artwork_id', 'creator', 'transaction_hash', 'block_number', 'registration_log_index'];
    const full = detail?.source === 'v41_projection';
    const sameMint = row.token_id ? row.token_id === detail?.token_id && row.mint_transaction_hash === detail?.mint_transaction_hash :
        row.token_id === null && row.mint_transaction_hash === null && ((!detail?.token_id && !detail?.mint_transaction_hash) ||
        (full && detail.minted === true && detail.ownership_status === 'verified' && /^[1-9]\d*$/.test(detail.token_id) &&
            /^0x[0-9a-f]{64}$/.test(detail.mint_transaction_hash) && !/^0x0+$/.test(detail.mint_transaction_hash)));
    assert.ok((full || detail?.source === 'ordinary_artwork_receipts') && detail.moderation_hidden !== true &&
        row.moderation_hidden !== true && sameMint && keys.every(key => Object.hasOwn(row, key) && detail[key] === row[key]),
        'Opening the gallery registration does not resolve the same visible receipt');
}

export async function checkPublicPilotRouting(origin, { fetchImpl = fetch, now = Date.now, reviewedSource = reviewedConfig, discovery = false, activeCatalog = false } = {}) {
    if (discovery && activeCatalog) throw new Error('Choose either --discovery or --active-catalog.');
    const base = new URL(origin);
    if (base.origin !== origin || !['https:', 'http:'].includes(base.protocol) ||
        (base.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) {
        throw new Error('Use an HTTPS origin or an HTTP loopback origin');
    }
    function request(path) {
        const url = new URL(path, base);
        assert.equal(url.origin, base.origin);
        return fetchImpl(url, { cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(12_000) });
    }
    async function read(path, format) {
        const response = await request(path);
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(path, base).pathname}`);
        return format === 'json' ? response.json() : response.text();
    }
    const issuer = new URLSearchParams({ chain_id: String(record.chainId), core_address: record.coreAddress });
    const work = new URLSearchParams(issuer);
    work.set('nft_address', record.nftAddress);
    work.set('artwork_id', record.registration.artworkId);
    const checks = {
        browser: async () => {
            const html = await read('/upload', 'text');
            const scripts = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*\ssrc=["'](\/contracts-config\.js(?:\?[^"'#]*)?)["'][^>]*>/gi)];
            assert.equal(scripts.length, 1, 'The upload page must load one contract configuration');
            checkBrowserConfig(await read(scripts[0][1], 'text'), reviewedSource);
        },
        indexer: async () => checkIndexer(await read('/api/public/indexer-status?' + issuer, 'json'), now()),
        artwork: async () => checkCard(await read('/api/public/artworks?' + work, 'json')),
        provenance: async () => checkHistory(await read('/api/public/artwork-provenance?' + work, 'json'))
    };
    if (discovery || activeCatalog) {
        checks.gallery = () => checkGalleryJourney(base, request, read, activeCatalog);
    }
    const results = await Promise.all(Object.entries(checks).map(async ([surface, check]) => {
        try {
            await check();
            return { surface, passed: true };
        } catch (error) {
            return { surface, passed: false, detail: error.message.split('\n')[0] };
        }
    }));
    return { origin, chainId: record.chainId, coreAddress: record.coreAddress, nftAddress: record.nftAddress,
        observedAt: new Date(now()).toISOString(), matched: results.every(check => check.passed), results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    const origins = args.filter(arg => arg !== '--discovery' && arg !== '--active-catalog');
    if (origins.length > 1 || origins.some(arg => arg.startsWith('--'))) {
        throw new Error('Usage: node scripts/check-public-pilot-routing.mjs [origin] [--discovery | --active-catalog]');
    }
    const report = await checkPublicPilotRouting(origins[0] || 'https://artsoulprotocol.com', {
        discovery: args.includes('--discovery'), activeCatalog: args.includes('--active-catalog')
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.matched) process.exitCode = 1;
}
