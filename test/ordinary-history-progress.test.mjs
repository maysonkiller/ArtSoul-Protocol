import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { checkOrdinaryHistoryContinuity, ordinaryHistoryProgress } from '../src/indexer/ordinary-nft-history.js';

const sale = JSON.parse(readFileSync(new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url)));
const mint = sale.mintBlockEvidence;
const origin = { fromBlock: sale.blockNumber, previousBlockHash: mint.previousBlockHash };
const zero = '0x' + '0'.repeat(40);
// The following empty block is recorded in the ordinary market rehearsal's hosted readback.
const nextHash = '0x01b98f8597bd4ab4c2606e54eb92aa7a7072ee2e68450c112eb52e94629183be';

function restoredHistory(t) {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    // Only the columns needed for a checkpoint read. Execute the worker's SQL verbatim.
    db.exec(`ATTACH DATABASE ':memory:' AS artsoul_private;
        CREATE TABLE artsoul_private.ordinary_issuers (chain_id INTEGER, core_address TEXT,
            nft_address TEXT, core_code_hash TEXT, nft_code_hash TEXT);
        CREATE TABLE artsoul_private.ordinary_nft_ranges (chain_id INTEGER, core_address TEXT,
            origin_block INTEGER, origin_previous_hash TEXT, from_block INTEGER, previous_hash TEXT,
            through_block INTEGER, through_hash TEXT, supply_before TEXT, supply_after TEXT, event_count INTEGER);
        CREATE TABLE artsoul_private.ordinary_nft_transfers (chain_id INTEGER, core_address TEXT,
            through_block INTEGER, token_id TEXT, from_wallet TEXT, to_wallet TEXT);`);
    db.prepare('INSERT INTO artsoul_private.ordinary_issuers VALUES (?,?,?,?,?)')
        .run(sale.chainId, sale.coreAddress, sale.nftAddress, sale.expectedCoreCodeHash, sale.expectedNftCodeHash);
    const client = { query(sql, values) {
        const params = Object.fromEntries(values.map((value, i) => ['$' + (i + 1), value]));
        return { rows: db.prepare(sql).all(params) };
    } };
    function range({ block = sale.blockNumber, through = block, previous = mint.previousBlockHash, hash = sale.blockHash,
        before = mint.mintCoverage.before, after = mint.mintCoverage.after, count = 1 } = {}) {
        db.prepare('INSERT INTO artsoul_private.ordinary_nft_ranges VALUES (?,?,?,?,?,?,?,?,?,?,?)')
            .run(sale.chainId, sale.coreAddress, origin.fromBlock, origin.previousBlockHash, block, previous,
                through, hash, before, after, count);
    }
    function transfer({ chain = sale.chainId, core = sale.coreAddress, through = sale.blockNumber, from = zero,
        to = mint.firstCollector } = {}) {
        db.prepare('INSERT INTO artsoul_private.ordinary_nft_transfers VALUES (?,?,?,?,?,?)')
            .run(chain, core, through, mint.tokenId, from, to);
    }
    return { client, range, transfer, progress: () => ordinaryHistoryProgress(client, sale, origin) };
}

const emptyNext = { block: sale.blockNumber + 1, previous: sale.blockHash, hash: nextHash,
    before: '1', after: '1', count: 0 };

test('resumes the signed sale 1 mint and a linked empty range', async t => {
    const store = restoredHistory(t);
    assert.deepEqual(await store.progress(), { ...origin, bootstrap: true, supply: '0' });
    store.range();
    store.transfer();
    assert.deepEqual(await store.progress(), { fromBlock: emptyNext.block, previousBlockHash: sale.blockHash,
        bootstrap: false, supply: '1' });
    store.range(emptyNext);
    assert.deepEqual(await store.progress(), { fromBlock: emptyNext.block + 1, previousBlockHash: nextHash,
        bootstrap: false, supply: '1' });
});

test('a restored header needs its own transfers before the worker can accept an empty next window', async t => {
    const store = restoredHistory(t);
    store.range();
    store.transfer({ chain: 8453 });
    store.transfer({ core: '0x' + '12'.repeat(20) });
    await assert.rejects(store.progress(), /transfer evidence/);
    await assert.rejects(checkOrdinaryHistoryContinuity(store.client, sale, origin, { events: [],
        fromBlock: emptyNext.block, previousBlockHash: sale.blockHash, bootstrap: false,
        mintCoverage: { before: '1' } }), /transfer evidence/);
    store.transfer();
    assert.equal((await store.progress()).fromBlock, emptyNext.block);
});

test('a transfer count alone cannot account for an increase in mint supply', async t => {
    const store = restoredHistory(t);
    store.range();
    store.transfer({ from: mint.firstCollector });
    await assert.rejects(store.progress(), /transfer evidence/);
});

test('a multi-block range can contain an ordinary transfer with constant supply', async t => {
    const store = restoredHistory(t);
    store.range();
    store.transfer();
    const through = emptyNext.block + 10;
    const hash = '0x' + 'ab'.repeat(32);
    store.range({ ...emptyNext, through, hash, count: 1 });
    store.transfer({ through, from: mint.firstCollector, to: '0x' + '12'.repeat(20) });
    assert.deepEqual(await store.progress(), { fromBlock: through + 1, previousBlockHash: hash,
        bootstrap: false, supply: '1' });
});

test('an empty tip cannot hide a missing mint from the preceding sale 1 range', async t => {
    const store = restoredHistory(t);
    store.range();
    store.range(emptyNext);
    await assert.rejects(store.progress(), /transfer evidence/);
    store.transfer();
    assert.equal((await store.progress()).fromBlock, emptyNext.block + 1);
});

test('a later empty range needs its preceding range, block hash and ending supply', async t => {
    for (const [label, change] of Object.entries({ missing: null, hash: { previous: nextHash },
        supply: { before: '2', after: '2' } })) {
        await t.test(label, async sub => {
            const store = restoredHistory(sub);
            if (change) {
                store.range();
                store.transfer();
            }
            store.range({ ...emptyNext, ...change });
            await assert.rejects(store.progress(), /preceding range/);
        });
    }
});
