import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { Interface, ZeroAddress, ZeroHash, keccak256, toQuantity, toBeHex } from 'ethers';
import { sequencedRead } from '../serve-rehearsal-review.mjs';
import { ordinaryDatabaseConnection } from '../sync-ordinary-history.mjs';
import { verifyFirstBidReceipt } from '../review-rehearsal-late-bid.mjs';
import { finalizedBlock, confirmFinalizedBlock, requireIndependentProviders } from '../verify-treasury-safes.mjs';

const record = JSON.parse(await readFile(new URL('../../docs/testnet/ordinary-auction-1-settlement.json', import.meta.url)));
const bidHash = '0xe486f15933f6892b415e4d5c93d174c459f85268e8ee2a56059dbe2e4aee9b89';
const api = new Interface([
  'function transferEpoch(uint256) view returns(uint256)', 'function ownerOf(uint256) view returns(address)',
  'function resaleListings(uint256) view returns(uint256,address,uint256,bytes32)',
  'function auctions(uint256) view returns(uint256,uint256,uint256,uint256,uint256,address,uint256,uint256,uint8,address)',
  'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)'
]);
const transfer = api.getEvent('Transfer');

async function stateAt(rpc, address, at, name) {
  const raw = await rpc('eth_call', [{to:address,data:api.encodeFunctionData(name,[1])},at]);
  const values = api.decodeFunctionResult(name,raw);
  assert.equal(api.encodeFunctionResult(name,values),raw.toLowerCase());
  return values;
}

// Ethereum's Transfer event also covers self-transfers, which do not increment
// transferEpoch. Scan the provider's indexed topic, not transactions in every block.
export async function scanTransfers(rpc, from, through, window = 50000) {
  assert(Number.isSafeInteger(from) && from >= record.blockNumber && Number.isSafeInteger(through) && through >= from);
  assert(Number.isInteger(window) && window > 0 && window <= 100000);
  const logs = [];
  for (let start=from; start<=through; start+=window) {
    const end = Math.min(through,start+window-1);
    const filter = {fromBlock:toQuantity(start),toBlock:toQuantity(end),
      address:record.nftAddress,topics:[transfer.topicHash,null,null,toBeHex(1,32)]};
    let rows;
    for (let attempt=0; ; attempt++) {
      try { rows = await rpc('eth_getLogs',[filter]); break; } catch (error) {
        if (attempt>=4 || !(error.retryable || error.name==='TimeoutError' || error.message==='fetch failed')) throw error;
        await delay(Math.max(error.retryAfterMs || 0,2000 * 2**attempt));
      }
    }
    assert(Array.isArray(rows) && rows.length < 1000, 'Unbounded or truncated token history');
    for (const log of rows) {
      const block = Number(BigInt(log.blockNumber)), index = Number(BigInt(log.logIndex));
      assert(Number.isSafeInteger(block) && block>=start && block<=end && Number.isSafeInteger(index) && index>=0);
      assert.equal(log.removed,false);
      assert.equal(log.address?.toLowerCase(),record.nftAddress);
      const {from:sender,to:recipient,tokenId} = api.decodeEventLog(transfer,log.data,log.topics);
      assert.equal(tokenId,1n);
      assert(/^0x[0-9a-f]{64}$/.test(log.blockHash) && /^0x[0-9a-f]{64}$/.test(log.transactionHash));
      logs.push({block,index,blockHash:log.blockHash,tx:log.transactionHash,from:sender.toLowerCase(),to:recipient.toLowerCase()});
    }
  }
  return logs.sort((left,right) => left.block-right.block || left.index-right.index);
}

export async function verifyFirstWorkHistory(providers, previous = null) {
  requireIndependentProviders(providers);
  const heads = await Promise.all(providers.map(rpc => finalizedBlock(record.chainId,rpc)));
  const cutoff = BigInt(heads[0].number)<=BigInt(heads[1].number) ? heads[0] : heads[1];
  const height = Number(BigInt(cutoff.number)), at = {blockHash:cutoff.hash,requireCanonical:true};
  assert(Number.isSafeInteger(height) && height>=record.blockNumber);
  if (previous) {
    assert(typeof previous.complete==='boolean' && Number.isSafeInteger(previous.through_block) && previous.through_block>=record.blockNumber &&
      previous.through_block<=height && /^0x[0-9a-f]{64}$/.test(previous.through_hash));
  }
  const observations = await Promise.all(providers.map(async (rpc,i) => {
    const header = await confirmFinalizedBlock(rpc,heads[i],cutoff);
    if (previous) await confirmFinalizedBlock(rpc,heads[i],{number:toQuantity(previous.through_block),hash:previous.through_hash});
    // The following deductions apply only to the independently pinned runtimes.
    const [coreCode,nftCode,epoch,owner,listing,auction] = await Promise.all([
      rpc('eth_getCode',[record.coreAddress,at]), rpc('eth_getCode',[record.nftAddress,at]),
      stateAt(rpc,record.nftAddress,at,'transferEpoch'), stateAt(rpc,record.nftAddress,at,'ownerOf'),
      stateAt(rpc,record.coreAddress,at,'resaleListings'), stateAt(rpc,record.coreAddress,at,'auctions')
    ]);
    assert.equal(keccak256(coreCode),record.expectedCoreCodeHash);
    assert.equal(keccak256(nftCode),record.expectedNftCodeHash);
    // Auction #1 was the first one ever opened. A sold work cannot reopen; every bid
    // after the first strictly increases the price. A winner who paid the reserve
    // therefore had exactly one bid, whose extension is verified from its receipt.
    assert(auction[0]===1n && auction[1]===1000000000000000n && auction[6]===auction[1] && auction[8]===4n &&
      auction[9].toLowerCase()===record.mintBlockEvidence.firstCollector);
    const supported = previous?.complete!==false && epoch[0]===0n && owner[0].toLowerCase()===record.mintBlockEvidence.firstCollector &&
      listing[0]===0n && listing[1]===ZeroAddress && listing[2]===0n && listing[3]===ZeroHash;
    const start = previous ? previous.through_block+1 : record.blockNumber;
    const movements = supported && start<=height ? await scanTransfers(rpc,start,height) : [];
    return {supported,movements,timestamp:header.timestamp};
  }));
  assert.deepEqual(observations[0],observations[1],'Providers disagree on the token history');
  const {supported,movements,timestamp} = observations[0];
  const mint = {block:record.blockNumber,index:record.mintBlockEvidence.transferLogIndex,blockHash:record.blockHash,
    tx:record.transactionHash,from:ZeroAddress,to:record.mintBlockEvidence.firstCollector};
  const complete = supported && (previous ? movements.length===0 : movements.length===1 &&
    Object.keys(mint).every(key => movements[0][key]===mint[key]));
  const proof = {through_block:height,through_hash:cutoff.hash,block_time:new Date(Number(BigInt(timestamp))*1000).toISOString(),complete};
  const bid = previous || await verifyFirstBidReceipt(bidHash,providers);
  return {...proof, bid_hash:bidHash, bid_block:previous?.bid_block ?? Number(bid.blockNumber),
    bid_log:previous?.bid_log ?? bid.acceptedLogIndex, extended_log:previous?.extended_log ?? bid.extendedLogIndex,
    bid_time:previous?.bid_time ?? bid.includedAt, new_deadline:previous?.new_deadline ?? bid.deadlineAfterThisBid};
}

async function updateCheckpoint(providers) {
  const pool = new pg.Pool({connectionString:await ordinaryDatabaseConnection(process.env),max:1,connectionTimeoutMillis:10000});
  try {
    const {rows:[prior]} = await pool.query('SELECT * FROM artsoul_private.first_work_history_checkpoint WHERE chain_id=84532');
    const previous = prior && {...prior,through_block:Number(prior.through_block)};
    const proof = await verifyFirstWorkHistory(providers,previous);
    const values = [proof.through_block,proof.through_hash,proof.block_time,proof.complete];
    const stored = prior ? await pool.query(`UPDATE artsoul_private.first_work_history_checkpoint
      SET through_block=$1,through_hash=$2,block_time=$3,complete=$4,checked_at=clock_timestamp()
      WHERE chain_id=84532 AND through_block=$5 AND through_hash=$6`,[...values,prior.through_block,prior.through_hash]) :
      await pool.query(`INSERT INTO artsoul_private.first_work_history_checkpoint
      (chain_id,core_address,artwork_id,through_block,through_hash,block_time,complete,bid_hash,bid_block,bid_log,extended_log,bid_time,new_deadline)
      VALUES(84532,$5,1,$1,$2,$3,$4,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
        [...values,record.coreAddress,proof.bid_hash,proof.bid_block,proof.bid_log,proof.extended_log,proof.bid_time,proof.new_deadline]);
    assert.equal(stored.rowCount,1,'A newer verifier committed first.');
    return proof;
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2] || '--read-only';
    assert(['--sync','--read-only'].includes(mode) && process.argv.length<=3);
    const endpoints = [process.env.ARTSOUL_ORDINARY_RPC_URL,process.env.ARTSOUL_ORDINARY_RPC_CHECK_URL];
    assert(endpoints.every(Boolean),'Two independent RPC URLs are required');
    const providers = endpoints.map(sequencedRead);
    console.log(JSON.stringify(await (mode==='--sync' ? updateCheckpoint(providers) : verifyFirstWorkHistory(providers))));
  } catch (error) {
    // Provider errors can contain private endpoint URLs.
    console.error('First-work history could not be verified.', error.code==='ERR_ASSERTION' ? error.operator : '');
    process.exitCode = 1;
  }
}
