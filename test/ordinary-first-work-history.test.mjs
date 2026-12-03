import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface, toBeHex, toQuantity, ZeroAddress } from 'ethers';
import { scanTransfers } from '../scripts/ordinary-indexer/first-work-history.mjs';

const mint = 64039544, address = '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c';
const holder = '0x' + '1'.repeat(40);
const abi = new Interface(['event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)']);
const event = abi.getEvent('Transfer');
function movement(block,sender) {
  return {...abi.encodeEventLog(event,[sender,holder,1n]),address,blockNumber:toQuantity(block),
    logIndex:'0x1',blockHash:'0x'+'b'.repeat(64),transactionHash:'0x'+'c'.repeat(64),removed:false};
}

test('bounded canonical scans include self-transfers and cover every block exactly once', async () => {
  const calls = [];
  const rows = await scanTransfers(async (method,[filter]) => {
    assert.equal(method,'eth_getLogs');
    assert.equal(filter.address,address);
    assert.deepEqual(filter.topics,[event.topicHash,null,null,toBeHex(1,32)]);
    calls.push([Number(BigInt(filter.fromBlock)),Number(BigInt(filter.toBlock))]);
    return calls.length===1 ? [movement(mint,ZeroAddress)] : calls.length===3 ? [movement(mint+5,holder)] : [];
  },mint,mint+5,2);
  assert.deepEqual(calls,[[mint,mint+1],[mint+2,mint+3],[mint+4,mint+5]]);
  assert.equal(rows.length,2);
  assert.equal(rows[1].from,rows[1].to);
  for (const bad of [{removed:true},{address:holder},{blockNumber:toQuantity(mint-1)}]) {
    await assert.rejects(() => scanTransfers(async () => [{...movement(mint,ZeroAddress),...bad}],mint,mint));
  }
});
