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
                last_indexed_at: new Date(now).toISOString(), confirmation_depth: 3,
                last_confirmed_block: record.blockNumber, last_indexed_block: record.blockNumber },
            latest_core_event: { contract_address: coreAddress, block_number: record.blockNumber }
        },
        '/api/public/artworks': { success: true, data: [{ ...scope, artwork_id: registration.artworkId,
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
function check(fixtures) {
    return checkPublicPilotRouting('https://pilot.example', { now: () => now, reviewedSource, fetchImpl: async (url, options) => {
        assert.equal(url.origin, 'https://pilot.example');
        assert.equal(options.redirect, 'error');
        if (url.pathname.startsWith('/api/')) {
            assert.equal(url.searchParams.get('chain_id'), String(chainId));
            assert.equal(url.searchParams.get('core_address'), coreAddress);
            if (!url.pathname.endsWith('indexer-status')) {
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
