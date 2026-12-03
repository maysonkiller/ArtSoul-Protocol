import assert from 'node:assert/strict';
import { AbiCoder, Interface, MaxUint256, toQuantity } from 'ethers';
import pg from 'pg';
import { ingestOrdinaryReceipt } from '../../scripts/read-ordinary-receipt.mjs';
import { resaleFixture } from './ordinary-resale-postgres.mjs';
import { discoverOrdinaryRegistrations } from '../../scripts/read-ordinary-registration-range.mjs';
import { syncOrdinaryHistory } from '../../scripts/sync-ordinary-history.mjs';
import { commitOrdinaryRegistrationRange, ordinaryRegistrationProgress } from '../../src/indexer/ordinary-registration-history.js';
import { readReviewedOrdinaryPair } from '../../scripts/read-reviewed-ordinary-pair.mjs';
import { sequencedRead } from '../../scripts/serve-rehearsal-review.mjs';

const abi = new Interface([
    'event ArtworkRegistered(uint256 indexed artworkId,address indexed creator,string metadataURI)',
    'function works(uint256) view returns (address,bytes,uint256,uint256)',
    'function workCount() view returns (uint256)'
]);
const creator = '0x' + '5'.repeat(40);

// Reuse the ordinary pair's two finalized RPC fixtures. Only the event and works() differ.
export function registrationFixture(id, options = {}) {
    const f = resaleFixture(id, {logIndex:0, ...options.location});
    const {location, pair} = f;
    const artworkId = options.artworkId ?? MaxUint256;
    const metadata = options.metadata ?? '0x6100ff';
    const common = {transactionHash:location.transactionHash, transactionIndex:'0x0',
        blockNumber:toQuantity(location.blockNumber), blockHash:location.blockHash};
    const log = { ...common, address:pair.coreAddress, logIndex:toQuantity(location.logIndex),
        topics:abi.encodeFilterTopics('ArtworkRegistered', [artworkId, creator]),
        data:AbiCoder.defaultAbiCoder().encode(['bytes'], [metadata]) };
    const providers = f.providers.map(base => Object.assign(async (method, params) => {
        if (method === 'eth_getTransactionReceipt') {
            assert.deepEqual(params, [location.transactionHash]);
            return {...common, status:'0x1', logs: options.logs?.(structuredClone(log)) ?? [log]};
        }
        if (method === 'eth_call' && params[0].data === abi.encodeFunctionData('works', [artworkId])) {
            assert.equal(params[0].to, pair.coreAddress);
            assert.deepEqual(params[1], {blockHash:location.blockHash, requireCanonical:true});
            return abi.encodeFunctionResult('works', [creator, options.workMetadata ?? metadata, 17n, 0n]);
        }
        return base(method, params);
    }, {origin:base.origin}));
    return {pair, location, providers};
}

export async function checkOrdinaryRegistrationIntake(pool) {
    const ingest = f => ingestOrdinaryReceipt('registration', pool, f.pair, f.location, f.providers);
    const first = registrationFixture(91), second = registrationFixture(92);
    const before = (await pool.query('SELECT * FROM public.indexer_state ORDER BY chain_id')).rows;
    const outcomes = await Promise.all([ingest(first), ingest(first), ingest(second)]);
    assert.deepEqual(outcomes.slice(0,2).map(o => o.inserted).sort(), [false, true]);
    assert.equal(outcomes[2].inserted, true);
    await assert.rejects(ingest(registrationFixture(91, {metadata:'0x62'})), /Conflicting finalized evidence/);
    await assert.rejects(ingest(registrationFixture(93, {location:first.location})), /Conflicting finalized evidence/);
    assert.equal((await pool.query('SELECT count(*) FROM artsoul_private.ordinary_issuers WHERE core_address=$1',
        [registrationFixture(93).pair.coreAddress])).rows[0].count, '0');
    const rows = await pool.query(`SELECT core_address, artwork_id, encode(metadata_uri,'hex') AS uri, log_index
        FROM artsoul_private.ordinary_registrations WHERE chain_id=84532 ORDER BY core_address`);
    assert.deepEqual(rows.rows, [first, second].map(f => ({core_address:f.pair.coreAddress, artwork_id:String(MaxUint256), uri:'6100ff', log_index:'0'})));
    for (const sql of ['UPDATE artsoul_private.ordinary_registrations SET creator=creator',
        'DELETE FROM artsoul_private.ordinary_registrations', 'TRUNCATE artsoul_private.ordinary_registrations']) {
        await assert.rejects(pool.query(sql), /append-only/);
    }
    const roles = await pool.query(`SELECT has_table_privilege(rolname,'artsoul_private.ordinary_registrations',
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS allowed FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')`);
    assert.equal(roles.rowCount, 3);
    assert.ok(roles.rows.every(row => !row.allowed));
    assert.deepEqual((await pool.query('SELECT * FROM public.indexer_state ORDER BY chain_id')).rows, before);
}

export async function checkRegistrationRangeIntake(pool) {
    const f = registrationFixture(96, { artworkId: 1n });
    const { pair, location } = f;
    const height = location.blockNumber;
    const origin = { fromBlock: height, previousBlockHash: '0x' + '35'.repeat(32) };
    const nextHash = '0x' + '36'.repeat(32);
    const providers = f.providers.map(base => Object.assign(async (method, params) => {
        if (method === 'eth_getBlockByNumber') {
            if (params[0] === 'finalized' || params[0] === toQuantity(height + 1)) {
                return { number: toQuantity(height + 1), hash: nextHash, transactions: [] };
            }
            if (params[0] === toQuantity(height - 1)) return { number: params[0], hash: origin.previousBlockHash };
        }
        if (method === 'eth_getCode' && params[1].blockHash === origin.previousBlockHash) return '0x6001';
        if (method === 'eth_call' && params[0].data === abi.encodeFunctionData('workCount')) {
            return abi.encodeFunctionResult('workCount', [params[1].blockHash === origin.previousBlockHash ? 0n : 1n]);
        }
        if (method === 'eth_getLogs') {
            if (params[0].fromBlock === toQuantity(height + 1)) return [];
            const receipt = await base('eth_getTransactionReceipt', [location.transactionHash]);
            return [{ ...receipt.logs[0], removed: false }];
        }
        if (params[1]?.blockHash === nextHash) return base(method, [params[0], { ...params[1], blockHash: location.blockHash }]);
        return base(method, params);
    }, { origin: base.origin }));
    const sync = preview => syncOrdinaryHistory({ pool, pair, origin, providers, maxBlocks: 1, registrationsOnly: true, preview });
    const status = () => syncOrdinaryHistory({ pool, pair, origin, providers, maxBlocks: 1, registrationsOnly: true, statusOnly: true });
    const count = async table => Number((await pool.query(`SELECT count(*) FROM artsoul_private.${table} WHERE chain_id=84532 AND core_address=$1`,
        [pair.coreAddress])).rows[0].count);
    const initialCursor = (await pool.query('SELECT * FROM public.indexer_state ORDER BY chain_id')).rows;
    assert.deepEqual(await status(), { status: 'uninitialized', throughBlock: null, blocksBehind: 2,
        finalized: height + 1, blockHash: null });
    assert.equal((await sync(true)).status, 'verified');
    assert.equal(await count('ordinary_registration_ranges'), 0);
    const verified = await discoverOrdinaryRegistrations(pair, height, height, providers, origin.previousBlockHash);
    const persist = batch => commitOrdinaryRegistrationRange(pool, pair, origin, batch);
    await assert.rejects(persist({ ...verified, registrations: [{ ...verified.registrations[0], nftAddress: pair.coreAddress }] }),
        /differs from its verified range/);
    assert.equal(await count('ordinary_registration_ranges'), 0);
    assert.equal(await count('ordinary_registrations'), 0);

    // A prior receipt-only intake and two racing range commits all refer to the same event.
    await ingestOrdinaryReceipt('registration', pool, pair, location, f.providers);
    const writes = await Promise.all([persist(verified), persist(verified)]);
    assert.deepEqual(writes.sort(), [false, true]);
    assert.equal(await count('ordinary_registrations'), 1);
    assert.equal(await count('ordinary_registration_ranges'), 1);
    assert.deepEqual(await status(), { status: 'behind', throughBlock: height, blocksBehind: 1,
        finalized: height + 1, blockHash: location.blockHash });
    const latest = await ordinaryRegistrationProgress(pool, pair, origin);
    assert.deepEqual(latest, { fromBlock: height + 1, previousBlockHash: location.blockHash, workCount: '1' });
    await assert.rejects(ordinaryRegistrationProgress(pool, { ...pair, nftAddress: pair.coreAddress }, origin), /checkpoint/);
    await assert.rejects(ordinaryRegistrationProgress(pool, pair, { ...origin, fromBlock: height - 1 }), /checkpoint/);
    const overlap = await discoverOrdinaryRegistrations(pair, height, height + 1, providers, origin.previousBlockHash);
    await assert.rejects(persist(overlap), /checkpoint changed/);
    assert.equal((await sync(true)).registrations, 0);
    assert.equal(await count('ordinary_registration_ranges'), 1);
    const restarted = new pg.Pool({ ...pool.options, max: 1 });
    try {
        const resumed = await syncOrdinaryHistory({ pool: restarted, pair, origin, providers, maxBlocks: 1, registrationsOnly: true });
        assert.equal(resumed.fromBlock, height + 1);
        assert.equal(resumed.throughBlock, height + 1);
    } finally { await restarted.end(); }
    assert.equal((await sync(false)).status, 'caught-up');
    assert.deepEqual(await status(), { status: 'caught-up', throughBlock: height + 1, blocksBehind: 0,
        finalized: height + 1, blockHash: nextHash });
    assert.equal(await persist(verified), false);
    assert.equal(await count('ordinary_registration_ranges'), 2);
    assert.equal(await count('ordinary_nft_ranges'), 0);
    assert.deepEqual((await pool.query('SELECT * FROM public.indexer_state ORDER BY chain_id')).rows, initialCursor);
    for (const role of ['anon', 'authenticated', 'service_role']) {
        assert.equal((await pool.query(`SELECT has_table_privilege($1,'artsoul_private.ordinary_registration_ranges',
            'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS allowed`, [role])).rows[0].allowed, false);
    }
}

export async function checkPublicRegistrationRanges(pool) {
    assert.equal(pool.options.host, '127.0.0.1');
    const pair = await readReviewedOrdinaryPair('docs/testnet/ordinary-auction-1-settlement.json');
    const origin = { fromBlock: 63521080, previousBlockHash: '0x1a6b9b7be2c2a0b6df9291e1b5b5391b8329231904661ff9a3dcd230ff2bc418' };
    const providers = ['https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com'].map(sequencedRead);
    const options = { pool, pair, origin, providers, maxBlocks: 1, registrationsOnly: true };
    const first = await syncOrdinaryHistory(options);
    assert.equal(first.status, 'committed');
    assert.equal(first.registrations, 1);
    assert.equal(first.workCountBefore, '0');
    const next = await syncOrdinaryHistory(options);
    assert.equal(next.status, 'committed');
    assert.equal(next.registrations, 0);
    assert.equal(next.previousBlockHash, first.blockHash);
    assert.equal(next.workCountAfter, '1');
    const { rows } = await pool.query(`SELECT artwork_id, transaction_hash, block_number, log_index, octet_length(metadata_uri) AS uri_bytes
        FROM artsoul_private.ordinary_registrations WHERE chain_id=$1 AND core_address=$2`, [pair.chainId,pair.coreAddress]);
    assert.deepEqual(rows, [{ artwork_id: '1', transaction_hash: '0xe6e6f19235b714814c40bb1ab20aebd4ff2408f17c9e8bc4f15e1e7ee391eacf',
        block_number: '63521080', log_index: '2', uri_bytes: 281 }]);
    return { first, next, registration: rows[0] };
}
