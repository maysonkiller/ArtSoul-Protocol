import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkPublicPilotRouting } from '../scripts/check-public-pilot-routing.mjs';

const record = JSON.parse(await readFile(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url)));
const { coreAddress, nftAddress, chainId, registration, mintBlockEvidence: mint } = record;
const scope = { chain_id: chainId, core_address: coreAddress, nft_address: nftAddress };
const now = Date.UTC(2026, 11, 2, 10);
const reviewedSource = 'window.ARTSOUL_CONTRACTS = ' + JSON.stringify({
    baseSepolia: { chainId, core: coreAddress, nft: nftAddress }
});
function responses() {
    return {
        '/upload': '<script src="/contracts-config.js?v=1" defer></script>',
        '/contracts-config.js': reviewedSource,
        '/api/public/indexer-status': {
            success: true, source: 'issuer_indexer_status', scope,
            indexer: { chain_id: chainId, contract_address: coreAddress, status: 'running', liveness: 'healthy',
                last_indexed_at: new Date(now).toISOString(), finality: 'finalized', finalized_block_hash: record.blockHash,
                nft_through_block: record.blockNumber, registration_through_block: record.blockNumber,
                last_confirmed_block: record.blockNumber, last_indexed_block: record.blockNumber },
            latest_core_event: { contract_address: coreAddress, block_number: record.blockNumber, transaction_hash: record.transactionHash, log_index: record.settlementLogIndex }
        },
        '/api/public/artworks': { success: true, data: [{ ...scope, id: `v41:${chainId}:${registration.artworkId}`, artwork_id: registration.artworkId,
            creator: registration.creator, transaction_hash: registration.transactionHash, block_number: registration.blockNumber,
            registration_log_index: registration.logIndex, token_id: mint.tokenId, mint_transaction_hash: record.transactionHash }] },
        '/api/public/artwork-provenance': { success: true, complete: true, ...scope, artwork_id: registration.artworkId,
            roles: { creator_address: registration.creator, first_collector_address: mint.firstCollector },
            events: [{ type: 'artwork_registered', transaction_hash: registration.transactionHash, block_number: registration.blockNumber,
                log_index: registration.logIndex }, { type: 'settlement_completed', transaction_hash: record.transactionHash,
                block_number: record.blockNumber, log_index: record.settlementLogIndex, auction_id: record.auctionId,
                token_id: mint.tokenId, first_collector_address: mint.firstCollector }] }
    };
}
function check(fixtures, options = {}) {
    return checkPublicPilotRouting('https://pilot.example', { now: () => now, reviewedSource, ...options, fetchImpl: async (url, requestOptions) => {
        assert.equal(url.origin, 'https://pilot.example');
        assert.equal(requestOptions.redirect, 'error');
        if (url.pathname === '/api/public/artworks' && url.searchParams.get('limit') === '200') {
            assert.equal(url.search, '?limit=200');
            return Response.json(fixtures.gallery);
        }
        if (url.pathname === '/api/public/artworks' && url.searchParams.get('view') === 'registration_receipts') {
            assert.equal(url.search, '?view=registration_receipts');
            return Response.json(fixtures.page);
        }
        if (url.pathname.startsWith('/artwork/')) {
            assert.equal(url.searchParams.get('core_address'), coreAddress);
            assert.equal(url.searchParams.get('nft_address'), nftAddress);
        }
        if (url.pathname.startsWith('/api/')) {
            assert.equal(url.searchParams.get('chain_id'), String(chainId));
            assert.equal(url.searchParams.get('core_address'), coreAddress);
            if (!url.pathname.endsWith('indexer-status')) {
                if (url.pathname === '/api/public/artworks' && url.searchParams.get('limit') === '1') {
                    assert.equal(url.searchParams.get('nft_address'), nftAddress);
                    return Response.json(fixtures.details[url.searchParams.get('artwork_id')]);
                }
                assert.equal(url.searchParams.get('artwork_id'), registration.artworkId);
                assert.equal(url.searchParams.get('nft_address'), nftAddress);
            }
        }
        const body = fixtures[url.pathname];
        if (body === undefined) return new Response(null, { status: 404 });
        return typeof body === 'string' ? new Response(body) : Response.json(body);
    } });
}
test('all four public routes identify the reviewed pair and the signed sale', async () => {
    assert.deepEqual((await check(responses())).results.filter(result => !result.passed), []);
});
test('another issuer with identical numeric IDs and a healthy chain summary cannot qualify', async () => {
    const fixtures = responses();
    fixtures['/contracts-config.js'] += ' /* other build */';
    fixtures['/api/public/indexer-status'] = { success: true, chains: [{ chain_id: chainId, liveness: 'healthy' }] };
    fixtures['/api/public/artworks'].data[0].core_address = nftAddress;
    fixtures['/api/public/artwork-provenance'].events[1].transaction_hash = registration.transactionHash;
    const report = await check(fixtures);
    assert.equal(report.matched, false);
    assert.deepEqual(report.results.filter(result => !result.passed).map(result => result.surface),
        ['browser', 'indexer', 'artwork', 'provenance']);
});
test('a stale cursor, a missing card or a disabled configuration cannot pass on the timeline alone', async () => {
    const fixtures = responses();
    fixtures['/upload'] = '<!--' + fixtures['/upload'] + '-->';
    fixtures['/api/public/indexer-status'].indexer.last_indexed_at = new Date(now - 130_000).toISOString();
    delete fixtures['/api/public/artworks'];
    const report = await check(fixtures);
    assert.equal(report.matched, false);
    assert.deepEqual(report.results.filter(result => result.passed).map(result => result.surface), ['provenance']);
});

test('a depth-only checkpoint or a single current worker cannot pass ordinary readiness', async () => {
    for (const patch of [{ finality: undefined, confirmation_depth: 3 }, { nft_through_block: record.blockNumber - 1 },
        { finalized_block_hash: '0x' + '0'.repeat(64) }]) {
        const fixtures = responses();
        Object.assign(fixtures['/api/public/indexer-status'].indexer, patch);
        assert.equal((await check(fixtures)).results.find(result => result.surface === 'indexer').passed, false);
    }
});

function discoveryFixtures() {
    const fixtures = responses();
    const row = { ...fixtures['/api/public/artworks'].data[0], id: `v41:${chainId}:2`, artwork_id: '2',
        token_id: null, mint_transaction_hash: null };
    fixtures['/gallery'] = '<script type="module" src="/assets/gallery-current.js"></script>';
    fixtures['/assets/gallery-current.js'] = 'model.receipt_catalog';
    fixtures['/artwork/2'] = '<div data-artwork-static-skeleton></div>';
    fixtures.gallery = { success: true, data: [{ id: row.id }], receipt_catalog: { ...scope } };
    fixtures.page = { success: true, source: 'ordinary_artwork_receipts', data: [row], next_before_artwork_id: null };
    fixtures.details = { 2: { success: true, data: [{ ...row, source: 'ordinary_artwork_receipts' }] } };
    return fixtures;
}

test('the normal gallery opens a visible signed registration alongside an older work with the same number', async () => {
    const fixtures = discoveryFixtures();
    assert.equal((await check(fixtures, { discovery: true })).matched, true);
    fixtures['/contracts-config.js'] += ' /* old publishing configuration */';
    fixtures['/api/public/artwork-provenance'].complete = false;
    const report = await check(fixtures, { discovery: true });
    assert.equal(report.matched, false);
    assert.deepEqual(report.results.filter(result => !result.passed).map(result => result.surface), ['browser', 'provenance']);
    assert.match(report.results.find(result => result.surface === 'provenance').detail, /incomplete lifecycle or transfer coverage/);
});

test('discovery follows a registration after its qualified detail gains ownership and mint evidence', async () => {
    const fixtures = discoveryFixtures();
    const card = fixtures.details[2].data[0];
    Object.assign(card, {source:'v41_projection', minted:false, token_id:''});
    delete card.mint_transaction_hash;
    assert.equal((await check(fixtures, { discovery: true })).matched, true);
    Object.assign(card, {minted:true, ownership_status:'verified', token_id:mint.tokenId, mint_transaction_hash:record.transactionHash});
    assert.equal((await check(fixtures, { discovery: true })).matched, true);
    Object.assign(fixtures.page.data[0], {token_id:mint.tokenId, mint_transaction_hash:record.transactionHash});
    assert.equal((await check(fixtures, { discovery: true })).matched, true);
    card.mint_transaction_hash = registration.transactionHash;
    assert.equal((await check(fixtures, { discovery: true })).matched, false);
});

test('stale code, missing catalog advertisement, wrong issuer and hidden or changed receipts fail discovery', async t => {
    const cases = {
        'old gallery build': f => { f['/assets/gallery-current.js'] = 'prototypeOnly()'; },
        'prototype-only feed': f => { delete f.gallery.receipt_catalog; },
        'catalog from another issuer': f => { f.gallery.receipt_catalog.nft_address = coreAddress; },
        'different issuer in the list': f => { f.page.data[0].core_address = nftAddress; },
        'no visible registrations': f => { f.page.data = []; },
        'hidden after listing': f => { f.details[2].data = []; },
        'wrong detail issuer': f => { f.details[2].data[0].nft_address = coreAddress; },
        'different receipt position': f => { f.details[2].data[0].registration_log_index += 1; },
        'stale mint information': f => { f.details[2].data[0].token_id = '5'; },
        'scoped link opens the wrong page': f => { f['/artwork/2'] = '<div>Home</div>'; }
    };
    for (const [name, change] of Object.entries(cases)) await t.test(name, async () => {
        const fixtures = discoveryFixtures();
        change(fixtures);
        const report = await check(fixtures, { discovery: true });
        assert.deepEqual(report.results.filter(result => !result.passed).map(result => result.surface), ['gallery']);
    });
});

function activeCatalogFixtures() {
    const fixtures = discoveryFixtures();
    const signedWork = fixtures['/api/public/artworks'].data[0];
    fixtures.gallery = { success: true, data: [fixtures.page.data[0], { ...signedWork }] };
    fixtures['/assets/gallery-current.js'] = 'loadArtworks()';
    fixtures['/artwork/1'] = fixtures['/artwork/2'];
    fixtures.details[1] = { success: true, data: [{ ...signedWork, source: 'v41_projection' }] };
    return fixtures;
}

test('active catalog follows the signed work from the default feed without a registration supplement', async () => {
    const fixtures = activeCatalogFixtures();
    delete fixtures.page;
    const report = await check(fixtures, { activeCatalog: true });
    assert.equal(report.results.length, 5);
    assert.deepEqual(report.results.filter(result => !result.passed), []);
});

test('supplementary or directly accessible receipts cannot mask a broken active catalog', async t => {
    const cases = {
        'empty default feed': f => { f.gallery.data = []; },
        'old works with no contract addresses': f => { delete f.gallery.data[0].core_address; },
        'mixed pairs with the same work number': f => { f.gallery.data.push({ ...f.gallery.data[1], core_address: nftAddress }); },
        'wrong chain': f => { f.gallery.data[0].chain_id = 8453; },
        'incomplete work link': f => { delete f.gallery.data[0].id; },
        'hidden work in the default feed': f => { f.gallery.data[0].moderation_hidden = true; },
        'reviewed work missing from the default feed': f => { f.gallery.data.pop(); },
        'duplicate reviewed work': f => { f.gallery.data.push({ ...f.gallery.data[1] }); },
        'different sale receipt in the feed': f => { f.gallery.data[1].mint_transaction_hash = registration.transactionHash; },
        'listing resolves to a different registration': f => { f.details[1].data[0].registration_log_index += 1; },
        'qualified artwork link fails to open': f => { delete f['/artwork/1']; }
    };
    for (const [name, change] of Object.entries(cases)) await t.test(name, async () => {
        const fixtures = activeCatalogFixtures();
        fixtures.gallery.receipt_catalog = scope;
        fixtures['/assets/gallery-current.js'] = 'loadArtworks(model.receipt_catalog)';
        change(fixtures);
        const report = await check(fixtures, { activeCatalog: true });
        assert.deepEqual(report.results.filter(result => !result.passed).map(result => result.surface), ['gallery']);
    });
});
