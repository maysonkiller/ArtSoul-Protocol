import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ordinaryDatabaseConnection, syncOrdinaryHistory } from '../scripts/sync-ordinary-history.mjs';
import { readRpc } from '../scripts/verify-treasury-safes.mjs';
import config from '../scripts/ordinary-indexer/ecosystem.config.cjs';
import check from '../scripts/ordinary-indexer/check.cjs';
import { ordinaryHistoryRpc } from '../scripts/ordinary-indexer/history-rpc.mjs';

test('PM2 follows one two-provider finalized head and uses a separate archive for deep NFT backfill', () => {
    const [registrations, nfts] = config.apps;
    assert.equal(config.apps.length, 2);
    assert.notEqual(registrations.name, nfts.name);
    assert.deepEqual(registrations.args.slice(1), ['63521080', '0x1a6b9b7be2c2a0b6df9291e1b5b5391b8329231904661ff9a3dcd230ff2bc418',
        '--follow', '--registrations']);
    assert.deepEqual(nfts.args.slice(1), ['64039544', '0xeb5bb4874c8dde84df485f109ee9f57063532b01aa1ba104eead34f7030b3892', '--follow']);
    for (const app of config.apps) {
        assert.equal(app.instances, 1);
        assert.ok(app.stop_exit_codes.includes(78));
        assert.equal(app.env.ARTSOUL_ORDINARY_RPC_CHECK_URL, 'https://base-sepolia-rpc.publicnode.com');
        assert.equal(app.env.ARTSOUL_ORDINARY_DATABASE_URL, undefined);
    }
    assert.equal(registrations.env.ARTSOUL_ORDINARY_RANGE_BLOCKS, '1000');
    assert.equal(registrations.env.ARTSOUL_ORDINARY_RPC_URL, nfts.env.ARTSOUL_ORDINARY_RPC_URL);
    assert.equal(registrations.env.ARTSOUL_ORDINARY_EMPTY_REGISTRATION_BLOCKS, '1000000');
    assert.equal(nfts.env.ARTSOUL_ORDINARY_RANGE_BLOCKS, '50000');
    assert.equal(nfts.env.ARTSOUL_ORDINARY_RPC_URL, 'https://sepolia.base.org');
    assert.equal(nfts.env.ARTSOUL_ORDINARY_ARCHIVE_RPC_URL, 'https://base-sepolia.gateway.tenderly.co');
    assert.equal(registrations.env.ARTSOUL_ORDINARY_ARCHIVE_RPC_URL, undefined);
});

test('PM2 fork import executes the worker CLI instead of leaving a silent online process', () => {
    const source = new URL('../scripts/sync-ordinary-history.mjs', import.meta.url);
    const run = spawnSync(process.execPath, ['--input-type=module','-e',`await import(${JSON.stringify(source.href)})`],
        { encoding: 'utf8', env: { ...process.env, pm_exec_path: fileURLToPath(source) } });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Usage: node scripts\/sync-ordinary-history/);
});

test('only deep NFT windows read from the archive and their endpoint hash still comes from the live chain', async () => {
    const hash = n => '0x'+n.toString(16).padStart(64,'0');
    const from = 100;
    const pair = { chainId:84532,coreAddress:'0x'+'1'.repeat(40),nftAddress:'0x'+'2'.repeat(40),
        expectedCoreCodeHash:hash(1),expectedNftCodeHash:hash(2) };
    const sampled = [];
    let head = 70000, archiveReads = 0;
    function live() { return async (method,params) => {
        if (method === 'eth_chainId') return '0x14a34';
        if (method !== 'eth_getBlockByNumber') throw new Error('ordinary live data reader');
        const n = params[0] === 'finalized' ? head : Number(BigInt(params[0]));
        sampled.push(n);
        return { number:'0x'+n.toString(16),hash:hash(n) };
    }; }
    const archive = async () => { archiveReads++; throw new Error('deep archive data reader'); };
    const options = { pair,origin:{fromBlock:from,previousBlockHash:hash(from-1)},maxBlocks:50000,
        providers:[live(),live()],archiveProviders:[archive,live()] };
    await assert.rejects(syncOrdinaryHistory(options),/deep archive data reader/);
    assert.ok(archiveReads > 0);
    assert.ok(sampled.includes(from+50000-1));
    archiveReads=0; sampled.length=0; head=8500;
    await assert.rejects(syncOrdinaryHistory(options),/ordinary live data reader/);
    assert.equal(archiveReads,0);
    assert.ok(sampled.includes(from+5000-1));
});

test('a lagging finalized node cannot rewind the saved registration cursor or hide a conflicting hash', async () => {
    const hash = n => '0x' + n.toString(16).padStart(64,'0');
    const pair = { chainId: 84532, coreAddress: '0x' + '1'.repeat(40), nftAddress: '0x' + '2'.repeat(40),
        expectedCoreCodeHash: hash(1), expectedNftCodeHash: hash(2) };
    const origin = { fromBlock: 10, previousBlockHash: hash(9) };
    const saved = { origin_block:10, origin_previous_hash:hash(9), through_block:20, through_hash:hash(20), work_count_after:'1',
        nft_address:pair.nftAddress,core_code_hash:hash(1),nft_code_hash:hash(2),linked:true,complete:true };
    const pool = { query: async query => { assert.match(query,/WITH recent/); return {rows:[saved]}; } };
    const node = head => async (method,params) => {
        if (method === 'eth_chainId') return '0x14a34';
        assert.equal(method,'eth_getBlockByNumber');
        const n = params[0] === 'finalized' ? head : Number(BigInt(params[0]));
        return { number:'0x'+n.toString(16),hash:hash(n) };
    };
    const run = () => syncOrdinaryHistory({pool,pair,origin,registrationsOnly:true,maxBlocks:200,providers:[node(18),node(21)]});
    assert.deepEqual(await run(),{status:'awaiting-finality',throughBlock:20,blockHash:hash(20),finalized:18});
    saved.through_hash=hash(99);
    await assert.rejects(run(),/disagree on the finalized block/);
});

test('the public Base endpoint receives adjacent bounded log filters in order', async () => {
    const origin = 'https://sepolia.base.org';
    const pages = [];
    const read = Object.assign(async (method,[filter]) => {
        pages.push([method, filter.address, filter.fromBlock, filter.toBlock]);
        return [{ blockNumber: filter.toBlock }];
    }, { origin });
    const filter = { fromBlock: '0x1', toBlock: '0x191', address: 'artwork' };
    assert.deepEqual(await ordinaryHistoryRpc(origin,read)('eth_getLogs',[filter]),
        [{ blockNumber: '0xc8' },{ blockNumber: '0x190' },{ blockNumber: '0x191' }]);
    assert.deepEqual(pages, [['eth_getLogs','artwork','0x1','0xc8'],['eth_getLogs','artwork','0xc9','0x190'],
        ['eth_getLogs','artwork','0x191','0x191']]);
    assert.equal(ordinaryHistoryRpc('https://base-sepolia-rpc.publicnode.com',read),read);
    await assert.rejects(ordinaryHistoryRpc(origin,async () => [{ blockNumber: '0x0' }])('eth_getLogs',[filter]),/invalid log subrange/);
    const failure = Object.assign(new Error('throttled'),{ retryable: true, retryAfterMs: 120000 });
    await assert.rejects(ordinaryHistoryRpc(origin,async () => { throw failure; })('eth_getLogs',[filter]), error => error === failure);
});

test('a configured credential file takes precedence and an invalid file cannot use an inherited database', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'artsoul-worker-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const env = { ARTSOUL_ORDINARY_DATABASE_FILE: path.join(dir, 'database-url'), ARTSOUL_ORDINARY_DATABASE_URL: 'other' };
    await assert.rejects(ordinaryDatabaseConnection(env), /dedicated database file/);
    const uri = 'postgresql://test@store.example/testnet?sslmode=verify-full';
    await writeFile(env.ARTSOUL_ORDINARY_DATABASE_FILE, uri + '\n');
    assert.equal(await ordinaryDatabaseConnection(env), uri);
    await writeFile(env.ARTSOUL_ORDINARY_DATABASE_FILE, uri + '&sslmode=disable');
    await assert.rejects(ordinaryDatabaseConnection(env), /dedicated database file/);
});

test('readiness requires the active PID, its recent successful observation and matching finalized checkpoint', () => {
    const now = Date.now();
    const checkpoint = { status: 'caught-up', chainId: 84532, coreAddress: '0x' + 'ab'.repeat(20), stream: 'registrations',
        throughBlock: 65, blockHash: '0x' + 'ea'.repeat(32) };
    const recent = { ...checkpoint, status: 'committed', pid: 123, observedAt: new Date(now - 60000).toISOString() };
    assert.equal(check.currentObservation(checkpoint, recent, 123, now), true);
    for (const change of [{ pid: 124 }, { blockHash: 'other' }, { throughBlock: 64 }, { stream: 'nft-history' },
        { status: 'verified' }, { observedAt: new Date(now - 121000).toISOString() }]) {
        assert.equal(check.currentObservation(checkpoint, { ...recent, ...change }, 123, now), false);
    }
    assert.equal(check.currentObservation({ ...checkpoint, status: 'behind' }, recent, 123, now), false);
    assert.equal(check.currentObservation(checkpoint, undefined, 0, now), false);
});

test('read-only RPC workers respect throttling and distinguish permanent provider errors', async t => {
    let response;
    t.mock.method(globalThis, 'fetch', async () => response);
    const rpc = readRpc('https://provider.example');
    response = new Response('', { status: 429, headers: { 'Retry-After': '122' } });
    await assert.rejects(rpc('eth_chainId', []), { retryable: true, retryAfterMs: 122000 });
    response = new Response('', { status: 401 });
    await assert.rejects(rpc('eth_chainId', []), { retryable: false });
    response = Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'request rate exceeded' } });
    await assert.rejects(rpc('eth_chainId', []), { retryable: true });
    response = Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'block range too wide' } });
    await assert.rejects(rpc('eth_getLogs', []), err => err.logRangeLimit === true && !err.retryable);
});

test('a moving live stream retains only the original shared height and age revalidated on two finalized nodes', async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 15000);
    const hash = n => '0x'+n.toString(16).padStart(64,'0');
    const base = { chainId:84532, coreAddress:'0xc4b756b6e3714e4bab6e7dd4965400f390403cd2', workerObservedAt:now.toISOString(),
        workerPid:100,stream:'registrations',status:'caught-up',throughBlock:31,blockHash:hash(31),finalized:31 };
    const nft = { ...base,workerPid:101,stream:'nft-history',status:'behind',throughBlock:30,blockHash:hash(30) };
    const original = { through_block:'30',through_hash:hash(30),observed_at:past };
    let rows = [original], secondHash = hash(30), secondHead = 31;
    const db = { query:async sql => { assert.match(sql,/JOIN artsoul_private.ordinary_registration_ranges/);
        assert.match(sql,/JOIN artsoul_private.ordinary_nft_ranges/); assert.match(sql,/120 seconds/); return {rows}; } };
    const rpc = (other=false) => async (method,params) => {
        if (method === 'eth_chainId') return '0x14a34';
        assert.equal(method,'eth_getBlockByNumber');
        const height = params[0] === 'finalized' ? (other ? secondHead : 31) : Number(BigInt(params[0]));
        return { number:'0x'+height.toString(16),hash:height === 30 && other ? secondHash : hash(height) };
    };
    const both = [rpc(),rpc(true)];
    assert.deepEqual(await check.retainCheckpoint(db,[base,nft],both),{ throughBlock:30,blockHash:hash(30),observedAt:past });
    const regressed={...nft,finalized:29,status:'awaiting-finality'};
    assert.deepEqual(await check.retainCheckpoint(db,[base,regressed],both),{ throughBlock:30,blockHash:hash(30),observedAt:past });
    secondHead=29;
    await assert.rejects(check.retainCheckpoint(db,[base,regressed],both),/not finalized/);
    secondHead=31;
    for (const change of [{workerPid:0},{workerObservedAt:new Date(now.getTime()-121000).toISOString()},
        {status:'uninitialized'},{throughBlock:29},{stream:'registrations'}]) {
        assert.equal(await check.retainCheckpoint(db,[base,{...nft,...change}],both),null);
    }
    secondHash=hash(81);
    await assert.rejects(check.retainCheckpoint(db,[base,nft],both),/disagree/);
    rows=[];
    assert.equal(await check.retainCheckpoint(db,[base,nft],both),null);
});

test('only a same-PID, same-hash, unexpired success survives a later temporary lower finalized tag', () => {
    const now = Date.now();
    const head = { chainId:84532,stream:'nft-history',coreAddress:'0x'+'a'.repeat(40),
        status:'caught-up',throughBlock:31,blockHash:'0x'+'a'.repeat(64) };
    const accepted = {...head,pid:63,status:'committed',observedAt:new Date(now-90000).toISOString()};
    const awaiting = {...accepted,status:'awaiting-finality',observedAt:new Date(now-30000).toISOString()};
    assert.equal(check.latestObservation(head,[accepted,awaiting],63,now),accepted);
    assert.equal(check.currentObservation(head,awaiting,63,now),false);
    for (const change of [{pid:62},{blockHash:'0x'+'b'.repeat(64)},{throughBlock:30},{coreAddress:'other'},
        {observedAt:new Date(now-121000).toISOString()}]) {
        assert.equal(check.latestObservation(head,[{...accepted,...change},awaiting],63,now),awaiting);
    }
    assert.equal(check.latestObservation(head,[accepted,{...awaiting,status:'uninitialized'},awaiting],63,now),awaiting);
    assert.equal(check.latestObservation({...head,status:'awaiting-finality'},[accepted,awaiting],63,now),awaiting);
});

test('a known cursor fork invalidates as-of health before rechecking an older block', async () => {
    const now = new Date();
    const hash = n => '0x'+n.toString(16).padStart(64,'0');
    const shared = { chainId:84532,coreAddress:'0xc4b756b6e3714e4bab6e7dd4965400f390403cd2',workerObservedAt:now.toISOString(),
        workerPid:111,status:'caught-up',finalized:31,throughBlock:31,blockHash:hash(31),stream:'registrations' };
    const nft = { ...shared,workerPid:112,stream:'nft-history',status:'behind',blockHash:hash(70) };
    const db = {query:async () => ({rows:[{observed_at:now,through_block:30,through_hash:hash(30)}]})};
    const providers = [() => assert.fail('known divergent cursor'),() => assert.fail('known divergent cursor')];
    assert.equal(await check.retainCheckpoint(db,[shared,nft],providers),null);
    assert.equal(await check.retainCheckpoint(db,[shared,{...nft,throughBlock:30}],providers),null);
});

test('public readiness uses the older live observation and the same finalized hash for both streams', () => {
    const now = Date.now(), observed = new Date(now - 30000).toISOString();
    const registration = { status: 'caught-up', ready: true, stream: 'registrations', chainId: 84532,
        coreAddress: '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2', blockHash: '0x' + '1'.repeat(64),
        throughBlock: 65, finalized: 65, blocksBehind: 0, workerObservedAt: observed };
    const nfts = { ...registration, stream: 'nft-history', workerObservedAt: new Date(now).toISOString() };
    assert.deepEqual(check.commonCheckpoint([registration, nfts], now), { observedAt: observed, throughBlock: 65, blockHash: nfts.blockHash });
    for (const change of [{ ready: false }, { status: 'behind' }, { blocksBehind: 1 }, { chainId: 8453 }, { coreAddress: 'other' },
        { finalized: 66 }, { blockHash: '0x' + '2'.repeat(64) }, { workerObservedAt: new Date(now + 1000).toISOString() },
        { throughBlock: 66, finalized: 66 }, { stream: 'registrations' }, { workerObservedAt: new Date(now - 121000).toISOString() }]) {
        assert.equal(check.commonCheckpoint([registration, { ...nfts, ...change }], now), null);
    }
    assert.equal(check.commonCheckpoint([nfts], now), null);
});
