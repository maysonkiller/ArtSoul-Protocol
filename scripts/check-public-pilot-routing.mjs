import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const record = JSON.parse(await readFile(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url), 'utf8'));
const reviewedConfig = await readFile(new URL('../contracts-config.js', import.meta.url), 'utf8');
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
        data.scope?.chain_id === record.chainId && sameAddress(data.scope.core_address, record.coreAddress) &&
        state?.chain_id === record.chainId && sameAddress(state.contract_address, record.coreAddress),
        'The response does not identify an indexer for the reviewed Core');
    const age = now - Date.parse(state.last_indexed_at);
    assert.ok(state.status === 'running' && state.liveness === 'healthy' && age >= -30_000 && age <= 120_000 &&
        state.confirmation_depth === 3 && Number.isSafeInteger(state.last_confirmed_block) &&
        state.last_confirmed_block >= record.blockNumber && Number.isSafeInteger(state.last_indexed_block) &&
        state.last_indexed_block >= state.last_confirmed_block, 'The issuer checkpoint is stale or incomplete');
    const event = data.latest_core_event;
    assert.ok(sameAddress(event?.contract_address, record.coreAddress) && Number.isSafeInteger(event.block_number) &&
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
        data.complete === true && sameAddress(data.roles?.creator_address, registration.creator) &&
        sameAddress(data.roles.first_collector_address, minted.firstCollector) && Array.isArray(data.events),
        'The public history does not identify the reviewed artwork and First Collector');
    assert.ok(data.events.some(event => event.type === 'artwork_registered' &&
        event.transaction_hash === registration.transactionHash && event.block_number === registration.blockNumber &&
        event.log_index === registration.logIndex) && data.events.some(event => event.type === 'settlement_completed' &&
        event.transaction_hash === record.transactionHash && event.block_number === record.blockNumber && event.log_index === record.settlementLogIndex &&
        event.auction_id === record.auctionId && event.token_id === minted.tokenId &&
        sameAddress(event.first_collector_address, minted.firstCollector)), 'The timeline is missing a reviewed receipt');
}

export async function checkPublicPilotRouting(origin, { fetchImpl = fetch, now = Date.now, reviewedSource = reviewedConfig } = {}) {
    const base = new URL(origin);
    if (base.origin !== origin || !['https:', 'http:'].includes(base.protocol) ||
        (base.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) {
        throw new Error('Use an HTTPS origin or an HTTP loopback origin');
    }
    async function read(path, format) {
        const response = await fetchImpl(new URL(path, base), { cache: 'no-store', redirect: 'error',
            signal: AbortSignal.timeout(12_000) });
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
    const report = await checkPublicPilotRouting(process.argv[2] || 'https://artsoulprotocol.com');
    console.log(JSON.stringify(report, null, 2));
    if (!report.matched) process.exitCode = 1;
}
