// Verify the opening and the close-in-settlement for the recorded Base Sepolia sale.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getAddress, Interface} from 'ethers';
import pg from 'pg';
import {appendExact} from '../src/indexer/finalized-evidence.js';
import {readOrdinarySettlement} from '../src/indexer/nft-deployment-proof.js';
import {appendOrdinarySettlement, withOrdinaryIssuer} from '../src/indexer/ordinary-settlement-intake.js';
import {checkReceipt, decodeReceiptLog, verifyTransactionPosition} from '../src/indexer/settlement-receipt.js';
import {readReviewedOrdinaryPair, verifyPairReading} from './read-reviewed-ordinary-pair.mjs';
import {inspectOpeningReceipt} from './review-rehearsal-artwork.mjs';
import {sequencedRead} from './serve-rehearsal-review.mjs';
import {confirmFinalizedBlock, finalizedBlock} from './verify-treasury-safes.mjs';

const file = new URL('../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url);
const openingHash = '0x9c13f650612551c6a13d0be018ce0cdc44036ba43de0e36e7a8b74f29e45d42d';
const events = new Interface(['event AuctionClosed(uint256 indexed auctionId,address indexed winner,uint256 deadline)']);

async function closedInPayment(rpc, sale) {
    const head = await finalizedBlock(sale.chainId, rpc);
    const header = await confirmFinalizedBlock(rpc, head, {number: '0x' + sale.blockNumber.toString(16), hash: sale.blockHash});
    const receipt = await rpc('eth_getTransactionReceipt', [sale.transactionHash]);
    checkReceipt(receipt, sale, sale.transactionHash);
    verifyTransactionPosition(receipt, header, sale.transactionHash);
    const logs = receipt.logs.filter(log => log.address.toLowerCase() === sale.coreAddress &&
        log.topics?.[0] === events.getEvent('AuctionClosed').topicHash);
    assert.equal(logs.length, 1);
    const {args, index} = decodeReceiptLog(events, 'AuctionClosed', logs[0], receipt);
    assert.equal(args.auctionId.toString(), sale.auctionId);
    assert.equal(args.winner.toLowerCase(), sale.firstCollector);
    assert(index < sale.creditLogIndex);
    assert.equal(args.deadline, BigInt(header.timestamp) + 86400n);
    return {index, deadline: new Date(Number(args.deadline) * 1000).toISOString()};
}

let pool;
try {
    const [mode = '--read-only', ...extra] = process.argv.slice(2);
    assert(['--read-only', '--persist'].includes(mode) && !extra.length, 'Invalid command');
    const endpoints = [process.env.ARTSOUL_ORDINARY_RPC_URL, process.env.ARTSOUL_ORDINARY_RPC_CHECK_URL];
    assert(endpoints.every(Boolean), 'Two independent RPC URLs are required');
    if (mode === '--persist') assert(process.env.ARTSOUL_ORDINARY_DATABASE_URL, 'An explicit ordinary database is required');
    const providers = endpoints.map(sequencedRead);
    const pair = await readReviewedOrdinaryPair(file);
    const record = JSON.parse(await readFile(file, 'utf8'));
    const sale = await verifyPairReading(pair, {auctionId: record.auctionId, blockNumber: record.blockNumber,
        blockHash: record.blockHash, transactionHash: record.transactionHash}, providers, readOrdinarySettlement);
    assert.equal(sale.runnerUpAccepted, false);
    const openings = await Promise.all(providers.map(p => inspectOpeningReceipt(p, openingHash, getAddress(sale.creator))));
    assert.deepEqual(openings[0], openings[1]);
    const open = openings[0];
    assert.equal(open.auctionId, sale.auctionId);
    assert.equal(open.artworkId, sale.artworkId);
    assert.equal(open.core.toLowerCase(), sale.coreAddress);
    assert(BigInt(open.block.number) > BigInt(record.registration.blockNumber) && BigInt(open.block.number) < BigInt(sale.blockNumber));
    const closings = await Promise.all(providers.map(p => closedInPayment(p, sale)));
    assert.deepEqual(closings[0], closings[1]);
    const close = closings[0];
    const row = {chain_id: sale.chainId, core_address: sale.coreAddress, auction_id: sale.auctionId, artwork_id: sale.artworkId,
        open_hash: open.txHash, open_block: Number(BigInt(open.block.number)), open_block_hash: open.block.hash, open_log: Number(open.logIndex),
        open_time: open.openedAt, start_wei: open.reserveWei, duration_seconds: Number(open.durationSeconds),
        close_hash: sale.transactionHash, close_block: sale.blockNumber, close_block_hash: sale.blockHash, close_log: close.index,
        winner: sale.firstCollector, payment_deadline: close.deadline};
    let inserted;
    if (mode === '--persist') {
        pool = new pg.Pool({connectionString: process.env.ARTSOUL_ORDINARY_DATABASE_URL, max: 1, connectionTimeoutMillis: 10000});
        inserted = await withOrdinaryIssuer(pool, {chainId: sale.chainId, contractAddress: sale.coreAddress, nftAddress: sale.nftAddress},
            {isCurrent: () => true}, sale, async client => {
                // Require the selected store to already contain the exact independently proven sale.
                if (await appendOrdinarySettlement(client, sale)) throw new Error('Missing matching original sale');
                return appendExact(client, 'ordinary_paid_auction_receipts', row);
            });
    }
    console.log(JSON.stringify({inserted, auction: row, rpcReadings: 2}));
} catch {
    console.error('Could not verify both auction receipts. Check the mode, both RPC endpoints, the reviewed sale and the selected database.');
    process.exitCode = 1;
} finally {
    await pool?.end();
}
