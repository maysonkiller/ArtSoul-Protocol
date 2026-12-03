import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ZeroAddress, ZeroHash, toQuantity } from 'ethers';
import pg from 'pg';
import { readOrdinaryResalePurchase, readOrdinarySettlement } from '../src/indexer/nft-deployment-proof.js';
import { checkOrdinaryHistoryContinuity, commitOrdinaryHistory, ordinaryHistoryProgress } from '../src/indexer/ordinary-nft-history.js';
import { commitOrdinaryRegistrationRange, ordinaryRegistrationProgress } from '../src/indexer/ordinary-registration-history.js';
import { discoverOrdinaryRegistrations } from './read-ordinary-registration-range.mjs';
import { checkOrdinaryTransferRange } from './read-ordinary-transfer-range.mjs';
import { InputError, readReviewedOrdinaryPair, verifyPairReading } from './read-reviewed-ordinary-pair.mjs';
import { ordinaryHistoryRpc } from './ordinary-indexer/history-rpc.mjs';
import { confirmFinalizedBlock, finalizedBlock, requireIndependentProviders } from './verify-treasury-safes.mjs';

const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && value !== ZeroHash;

export async function ordinaryDatabaseConnection(env) {
    if (env.ARTSOUL_ORDINARY_DATABASE_FILE) {
        try {
            const uri = (await readFile(env.ARTSOUL_ORDINARY_DATABASE_FILE, 'utf8')).trim();
            const parsed = new URL(uri);
            if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || parsed.pathname.length < 2 ||
                parsed.searchParams.getAll('sslmode').length !== 1 || parsed.searchParams.get('sslmode') !== 'verify-full') {
                throw new Error();
            }
            return uri;
        } catch {
            throw new InputError('The dedicated database file must contain one PostgreSQL URL with sslmode=verify-full.');
        }
    }
    if (!env.ARTSOUL_ORDINARY_DATABASE_URL) throw new InputError('Configure the private ordinary checkpoint database.');
    return env.ARTSOUL_ORDINARY_DATABASE_URL;
}

async function readSnapshot(pool, pair, read) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const { rows: [scope] } = await client.query("SELECT current_user = 'artsoul_ordinary_ingest' AS scoped");
        if (scope.scoped) {
            // This login is confined by RLS to one already-seeded issuer. Hidden anchors must fail closed.
            const anchor = await client.query(`SELECT 1 FROM artsoul_private.ordinary_issuers i
                WHERE i.chain_id=$1 AND i.core_address=$2 AND i.nft_address=$3
                    AND i.core_code_hash=$4 AND i.nft_code_hash=$5
                    AND EXISTS (SELECT 1 FROM artsoul_private.ordinary_registration_ranges r
                        WHERE (r.chain_id,r.core_address)=(i.chain_id,i.core_address) AND r.from_block=r.origin_block)
                    AND EXISTS (SELECT 1 FROM artsoul_private.ordinary_nft_ranges n
                        WHERE (n.chain_id,n.core_address)=(i.chain_id,i.core_address) AND n.from_block=n.origin_block)`,
                [pair.chainId,pair.coreAddress.toLowerCase(),pair.nftAddress.toLowerCase(),
                    pair.expectedCoreCodeHash.toLowerCase(),pair.expectedNftCodeHash.toLowerCase()]);
            if (anchor.rowCount !== 1) throw new Error('Scoped worker does not see both reviewed issuer anchors');
        } else {
            await client.query('SET LOCAL row_security = off');
        }
        const result = await read(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

export async function syncOrdinaryHistory({ pool, preview = false, statusOnly = false, pair, origin, providers, archiveProviders, maxBlocks, maxEmptyBlocks = maxBlocks, registrationsOnly = false }) {
    if (pair.chainId !== 84532 || !Number.isSafeInteger(origin.fromBlock) || origin.fromBlock < 1 ||
        !hash(origin.previousBlockHash) || !Number.isSafeInteger(maxBlocks) || maxBlocks < 1 || maxBlocks > 50000) {
        throw new InputError('Supply a Base Sepolia pair, a reviewed origin block and predecessor hash, and a bounded range.');
    }
    if (registrationsOnly && maxBlocks > 1000) throw new InputError('Registration windows are limited to 1000 blocks.');
    if (!Number.isSafeInteger(maxEmptyBlocks) || maxEmptyBlocks < maxBlocks || maxEmptyBlocks > 1000000) throw new InputError('Invalid empty registration proof window.');
    requireIndependentProviders(providers);
    if ((preview || statusOnly) && !pool) throw new InputError('Select a private checkpoint database for the read.');
    let next = { ...origin, bootstrap: true, supply: '0', workCount: '0' };
    const progress = registrationsOnly ? ordinaryRegistrationProgress : ordinaryHistoryProgress;
    if (preview || statusOnly) next = await readSnapshot(pool, pair, client => progress(client, pair, origin));
    else if (pool) next = await progress(pool, pair, origin);
    const heads = await Promise.all(providers.map(rpc => finalizedBlock(pair.chainId, rpc)));
    const common = BigInt(heads[0].number) <= BigInt(heads[1].number) ? heads[0] : heads[1];
    await Promise.all(providers.map((rpc, i) => confirmFinalizedBlock(rpc, heads[i], common)));
    const finalized = Number(BigInt(common.number));
    if (!Number.isSafeInteger(finalized)) throw new Error('Invalid ordinary finalized height');
    if (next.fromBlock - 1 > finalized) {
        if (next.fromBlock <= origin.fromBlock) throw new Error('Ordinary finalized head precedes the reviewed origin');
        const checkpoint = { number: toQuantity(next.fromBlock - 1), hash: next.previousBlockHash };
        await Promise.all(providers.map((rpc,i) => BigInt(heads[i].number) >= BigInt(checkpoint.number)
            ? confirmFinalizedBlock(rpc,heads[i],checkpoint) : undefined));
        // A provider can temporarily report an older finalized head. Never rewind or publish readiness.
        return { status: 'awaiting-finality', throughBlock: next.fromBlock - 1, blockHash: next.previousBlockHash, finalized };
    }
    if (statusOnly) {
        const checkpoint = { number: toQuantity(next.fromBlock - 1), hash: next.previousBlockHash };
        await Promise.all(providers.map((rpc, i) => confirmFinalizedBlock(rpc, heads[i], checkpoint)));
        const uninitialized = next.fromBlock === origin.fromBlock;
        const blocksBehind = finalized - (next.fromBlock - 1);
        const status = uninitialized ? 'uninitialized' : blocksBehind === 0 ? 'caught-up' : 'behind';
        return { status, throughBlock: uninitialized ? null : next.fromBlock - 1, blocksBehind, finalized,
            blockHash: uninitialized ? null : next.previousBlockHash };
    }
    // Archive nodes can lag the finalized tip. Reserve their wide log windows for deep backfill.
    const deepHistory = !registrationsOnly && archiveProviders && finalized - next.fromBlock >= maxBlocks + 10000;
    const rangeLimit = !registrationsOnly && archiveProviders && !deepHistory ? Math.min(5000, maxBlocks) : maxBlocks;
    const blockNumber = Math.min(next.fromBlock + rangeLimit - 1, finalized);
    if (next.fromBlock > blockNumber) {
        if (common.hash.toLowerCase() !== next.previousBlockHash) throw new Error('Ordinary finalized head differs from the checkpoint');
        return { status: next.fromBlock === origin.fromBlock ? 'awaiting-first-range' : 'caught-up', throughBlock: finalized, blockHash: common.hash };
    }
    if (registrationsOnly) {
        let probeEnd = Math.min(next.fromBlock + maxEmptyBlocks - 1, finalized);
        if (pool && probeEnd > blockNumber) {
            // A separately verified receipt can suggest a boundary. Both RPCs still prove every interval.
            const { rows: [known] } = await pool.query(`SELECT block_number FROM artsoul_private.ordinary_registrations
                WHERE chain_id=$1 AND core_address=$2 AND artwork_id=$3`,
                [pair.chainId,pair.coreAddress.toLowerCase(),(BigInt(next.workCount) + 1n).toString()]);
            if (known) probeEnd = Math.min(probeEnd, Number(known.block_number) - 1);
        }
        let batch;
        while (probeEnd > blockNumber) {
            const probe = await discoverOrdinaryRegistrations(pair,next.fromBlock,probeEnd,providers,next.previousBlockHash,true);
            if (probe.workCountBefore !== next.workCount) throw new Error('Empty-range predecessor count differs from the stored checkpoint.');
            if (probe.workCountAfter === probe.workCountBefore) { batch = probe; break; }
            probeEnd = next.fromBlock + Math.floor((probeEnd - next.fromBlock) / 2);
        }
        batch ??= await discoverOrdinaryRegistrations(pair, next.fromBlock, blockNumber, providers, next.previousBlockHash);
        if (batch.workCountBefore !== next.workCount || (batch.blockNumber === finalized && batch.blockHash !== common.hash.toLowerCase())) {
            throw new Error('Registration range differs from the previous work count or finalized head.');
        }
        const persist = pool && !preview;
        if (persist) await commitOrdinaryRegistrationRange(pool, pair, origin, batch);
        if (preview) {
            const current = await readSnapshot(pool, pair, client => progress(client, pair, origin));
            if (current.fromBlock !== next.fromBlock || current.previousBlockHash !== next.previousBlockHash ||
                current.workCount !== next.workCount) throw new Error('Ordinary registration history checkpoint changed');
        }
        return { status: persist ? 'committed' : 'verified', fromBlock: next.fromBlock, throughBlock: batch.blockNumber,
            blockHash: batch.blockHash, previousBlockHash: next.previousBlockHash, finalized,
            workCountBefore: batch.workCountBefore, workCountAfter: batch.workCountAfter, registrations: batch.registrations.length };
    }
    const tag = toQuantity(blockNumber);
    const historyProviders = deepHistory ? archiveProviders : providers;
    requireIndependentProviders(historyProviders);
    const endpoint = blockNumber === finalized ? common : await providers[0]('eth_getBlockByNumber', [tag, false]);
    if (endpoint?.number !== tag || !hash(endpoint.hash)) throw new Error('Invalid ordinary range endpoint');
    const batch = await checkOrdinaryTransferRange(pair, { ...next, maxBlocks: rangeLimit, blockNumber, blockHash: endpoint.hash, reviewResales: true }, historyProviders);
    if (next.supply !== batch.mintCoverage.before) throw new Error('Ordinary NFT supply differs from the retained checkpoint');
    const sales = [];
    for (const event of batch.events) {
        if (event.eventData.from !== ZeroAddress) continue;
        sales.push(await verifyPairReading(pair, { tokenId: event.eventData.tokenId, transactionHash: event.transactionHash,
            blockNumber: event.blockNumber, blockHash: event.blockHash }, historyProviders, readOrdinarySettlement));
    }
    const resales = [];
    for (const purchase of batch.purchases) {
        resales.push(await verifyPairReading(pair, purchase, historyProviders, readOrdinaryResalePurchase));
    }
    const persist = pool && !preview;
    if (persist) await commitOrdinaryHistory(pool, pair, origin, batch, sales, resales);
    if (preview) await readSnapshot(pool, pair, client => checkOrdinaryHistoryContinuity(client, pair, origin, batch));
    return { status: persist ? 'committed' : 'verified', fromBlock: batch.fromBlock, throughBlock: batch.blockNumber,
        ...(preview && { previousBlockHash: next.previousBlockHash }),
        blockHash: batch.blockHash, finalized, transfers: batch.events.length, primarySales: sales.length, resales: resales.length,
        supply: batch.mintCoverage.after };
}

// PM2 imports ESM from its fork wrapper, which stays in argv[1].
const entryFile = process.env.pm_exec_path || process.argv[1];
if (entryFile && import.meta.url === pathToFileURL(entryFile).href) {
    let pool;
    try {
        const [file, start, predecessor, mode = '--read-only', ...extra] = process.argv.slice(2);
        const registrationsOnly = extra.length === 1 && extra[0] === '--registrations';
        if (!file || !/^[1-9]\d*$/.test(start) || !hash(predecessor) || !['--read-only','--status','--preview-next','--once','--follow'].includes(mode) ||
            (extra.length && !registrationsOnly)) {
            throw new InputError('Usage: node scripts/sync-ordinary-history.mjs PAIR FIRST_BLOCK PREDECESSOR_HASH [--read-only|--status|--preview-next|--once|--follow] [--registrations]');
        }
        const pair = await readReviewedOrdinaryPair(file);
        const urls = [process.env.ARTSOUL_ORDINARY_RPC_URL, process.env.ARTSOUL_ORDINARY_RPC_CHECK_URL];
        if (!urls.every(Boolean)) throw new InputError('Configure both independent ordinary RPC endpoints.');
        const providers = urls.map(url => ordinaryHistoryRpc(url));
        const archiveProviders = process.env.ARTSOUL_ORDINARY_ARCHIVE_RPC_URL
            ? [ordinaryHistoryRpc(process.env.ARTSOUL_ORDINARY_ARCHIVE_RPC_URL), providers[1]] : undefined;
        const origin = { fromBlock: Number(start), previousBlockHash: predecessor.toLowerCase() };
        let maxBlocks = Number(process.env.ARTSOUL_ORDINARY_RANGE_BLOCKS ?? 200);
        const maxEmptyBlocks = Number(process.env.ARTSOUL_ORDINARY_EMPTY_REGISTRATION_BLOCKS ?? maxBlocks);
        const catchupMs = Number(process.env.ARTSOUL_ORDINARY_CATCHUP_DELAY_MS ?? 1000);
        if (mode === '--follow' && (!Number.isSafeInteger(catchupMs) || catchupMs < 1000 || catchupMs > 60000)) {
            throw new InputError('Use a catch-up delay between 1000 and 60000 milliseconds.');
        }
        if (mode !== '--read-only') {
            const connectionString = await ordinaryDatabaseConnection(process.env);
            pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 10000, statement_timeout: 30000 });
        }
        let retryMs = 5000;
        for (;;) {
            try {
                const result = await syncOrdinaryHistory({ pool, preview: mode === '--preview-next', statusOnly: mode === '--status',
                    pair, origin, providers, archiveProviders, maxBlocks, maxEmptyBlocks, registrationsOnly });
                console.log(JSON.stringify({ ...result, chainId: pair.chainId, coreAddress: pair.coreAddress, pid: process.pid,
                    stream: registrationsOnly ? 'registrations' : 'nft-history', observedAt: new Date().toISOString() }));
                if (mode !== '--follow') break;
                retryMs = 5000;
                // Sample both streams on the same UTC minute when following the tip.
                await delay(result.status !== 'committed' || result.throughBlock === result.finalized ? 60000 - Date.now() % 60000 : catchupMs);
            } catch (error) {
                if (mode === '--follow' && !registrationsOnly && error.logRangeLimit && maxBlocks > 200) {
                    maxBlocks = Math.max(200, Math.floor(maxBlocks / 2));
                    console.error('RPC log range limit. Retrying the same checkpoint with ' + maxBlocks + ' blocks.');
                    continue;
                }
                const retryable = error.name === 'TimeoutError' || error.message === 'fetch failed' ||
                    error.retryable === true || ['Ordinary NFT history checkpoint changed',
                        'Ordinary registration history checkpoint changed'].includes(error.message) ||
                    ['40001','40P01','ECONNRESET','ECONNREFUSED','ETIMEDOUT'].includes(error.code);
                if (mode !== '--follow' || !retryable) throw error;
                console.error(error.code === 'FINALIZED_HEAD_BEHIND'
                    ? 'Finalized RPC head moved behind the selected range. Retrying from the last committed checkpoint.'
                    : 'Ordinary history temporarily unavailable. Retrying from the last committed range.');
                await delay(Math.max(retryMs, error.retryAfterMs || 0));
                retryMs = Math.min(retryMs * 2, 60000);
            }
        }
    } catch (error) {
        const category = ['INVALID_FINALIZED_HEADER','FINALIZED_HASH_MISMATCH'].includes(error.code) ? error.code : 'PROOF_OR_STORAGE';
        console.error(error instanceof InputError ? error.message :
            'Ordinary history stopped (' + category + '). Check the reviewed origin, finalized receipts, independent RPCs and private database before restarting.');
        process.exitCode = process.argv.includes('--follow') ? 78 : 1;
    } finally {
        await pool?.end();
    }
}
