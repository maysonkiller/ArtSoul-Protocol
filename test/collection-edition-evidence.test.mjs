import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Interface, keccak256, ZeroAddress } from 'ethers';
import { checkIssuedEdition } from '../scripts/check-collection-metadata.mjs';
import { rehearsalCore } from '../scripts/rehearsal-review/deployment.mjs';
import { createAuctionMintDraft } from '../src/features/collections/launch-config.js';
import { expectedPhaseCommitment, phaseTuple, preparePhaseCallReview } from '../src/features/collections/phase-call-review.js';

test('one paid edition follows its winning bid, settlement and gifted delivery through two finalized readings', async t => {
    const address = '0x' + '1'.repeat(40), buyer = '0x' + '2'.repeat(40), recipient = '0x' + '3'.repeat(40);
    const owner = '0x' + '4'.repeat(40), treasury = '0x' + '5'.repeat(40);
    const cid = 'Qm' + 'a'.repeat(44);
    const draft = createAuctionMintDraft();
    Object.assign(draft, { name: 'Spring editions', maxSupply: 4, description: 'Artist editions.', holderRights: 'Personal display.' });
    draft.media.metadataBaseURI = 'ipfs://' + cid + '/art/';
    Object.assign(draft.phases[0], { allocation: 2, startAt: '2027-01-01T00:00:00Z', endAt: '2027-01-02T00:00:00Z' });
    Object.assign(draft.phases[1], { allocation: 2, startAt: draft.phases[0].endAt, endAt: '2027-01-03T00:00:00Z' });
    draft.phases[0].pricing.priceEth = '0.000000000000000031';
    const json = JSON.stringify(draft);
    const { phases } = preparePhaseCallReview(json);
    const commitment = expectedPhaseCommitment(84532, address, phases);
    const block = { hash: '0x' + 'a'.repeat(64), number: '0x10' };
    const transactions = ['1', '2', '3', '4'].map(n => '0x' + n.repeat(64));
    const [lock, bid, settlement, issuance] = transactions;
    const hashes = { lock, bid, settlement, issuance };
    const code = '0x6011', runtime = keccak256(code);
    const body = JSON.stringify({ name: 'Second edition', image: 'ipfs://' + cid + '/art.png' });
    const digest = createHash('sha256').update(body).digest('hex');
    const fetch = t.mock.method(globalThis, 'fetch', async url => {
        assert.equal(url.href, 'https://ipfs.io/ipfs/' + cid + '/art/2');
        return new Response(body);
    });
    const abi = new Interface([
        'function name() returns (string)', 'function maxSupply() returns (uint32)', 'function creator() returns (address)',
        'function firstCollector(uint256) returns (address)', 'function ownerOf(uint256) returns (address)', 'function tokenURI(uint256) returns (string)',
        'function marketplaceRegistry() returns (address)', 'function protocolReceiver() returns (address)', 'function protocolTreasury() returns (address)',
        'function royaltyInfo(uint256,uint256) returns (address,uint256)', 'function mintPrice(uint256) returns (uint256)',
        'function bids(uint256,address) returns (uint256,uint256,bool,bool,bool)',
        'function phase(uint256) returns (' + phaseTuple + ',tuple(uint32,uint32,uint256,uint256,bool,bool))',
        'event ConfigurationLocked(bytes32 indexed commitment,uint256 chainId)', 'event BidPlaced(uint256 indexed phaseId,address indexed bidder,uint256 amount,uint256 sequence)',
        'event AuctionFinalized(uint256 indexed phaseId,uint256 clearingPrice,uint256 winners,bool subscribed)',
        'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)',
        'event CollectionMinted(uint256 indexed phaseId,address indexed payer,address indexed recipient,uint256 firstTokenId,uint256 quantity,uint256 unitPrice)'
    ]);
    function node({ duplicateBid = false, duplicateSettlement = false, paid = 60n, delivery = recipient, claimed = true,
        winners = 2, recordedWinners = winners, price = 42n } = {}) {
        return async (method, params) => {
            if (method === 'eth_chainId') return '0x14a34';
            if (method === 'eth_getBlockByNumber') return { ...block, transactions };
            if (method === 'eth_getTransactionReceipt') {
                const hash = params[0], index = transactions.indexOf(hash);
                assert.notEqual(index, -1);
                const receipt = { blockHash: block.hash, blockNumber: block.number, status: '0x1', transactionHash: hash, transactionIndex: '0x' + index };
                const event = (name, args, index) => ({ ...receipt, address, ...abi.encodeEventLog(name, args), logIndex: '0x' + index });
                const bidEvent = event('BidPlaced', [0, buyer, paid, 2], 1);
                const paidEvent = event('AuctionFinalized', [0, price, winners, winners === 2], 3);
                const logs = [
                    [event('ConfigurationLocked', [commitment, 84532], 0)],
                    duplicateBid ? [bidEvent, { ...bidEvent, logIndex: '0x2' }] : [bidEvent],
                    duplicateSettlement ? [paidEvent, { ...paidEvent, logIndex: '0x6' }] : [paidEvent],
                    [event('Transfer', [ZeroAddress, delivery, 2], 4), event('CollectionMinted', [0, buyer, delivery, 2, 1, price], 5)]
                ];
                return { ...receipt, logs: logs[index] };
            }
            assert.deepEqual(params[1], { blockHash: block.hash, requireCanonical: true });
            if (method === 'eth_getCode') { assert.equal(params[0], address); return code; }
            assert.equal(method, 'eth_call');
            const call = abi.parseTransaction(params[0]);
            assert.equal(params[0].to, call.name === 'protocolTreasury' ? rehearsalCore : address);
            if (call.name === 'bids') assert.deepEqual([...call.args], [0n, buyer]);
            if (call.name === 'mintPrice') { assert.equal(winners, 2); assert.equal(call.args[0], 1n); }
            if (['ownerOf', 'tokenURI', 'royaltyInfo', 'firstCollector'].includes(call.name)) assert.equal(call.args[0], 2n);
            const values = { name: [draft.name], maxSupply: [4], creator: [address], firstCollector: [buyer], ownerOf: [owner],
                tokenURI: [draft.media.metadataBaseURI + '2'], marketplaceRegistry: [rehearsalCore], protocolReceiver: [treasury],
                protocolTreasury: [treasury], royaltyInfo: [address, 0], bids: [60n, 2, true, claimed, true], mintPrice: [42n],
                phase: [phases[0].config, [2, recordedWinners, recordedWinners, price, true, recordedWinners === 2]] };
            return abi.encodeFunctionResult(call.fragment, values[call.name]);
        };
    }
    const check = (settings, receipts = hashes) => checkIssuedEdition(json, address, runtime, digest, [node(settings), node(settings)], '2', recipient, receipts);
    const report = await check();
    assert.equal(report.firstCollector, buyer);
    assert.equal(report.owner, owner);
    assert.equal(report.provenance.mintRecipient, recipient);
    assert.equal(report.provenance.bidWei, '60');
    assert.equal(report.provenance.unitPriceWei, '42');
    assert.equal(report.publicMintPriceWei, '42');
    const under = await check({ winners: 1, price: 31n });
    assert.equal(under.provenance.unitPriceWei, '31');
    assert.equal(under.publicMintPriceWei, null);
    await assert.rejects(check({ duplicateBid: true }), /Expected one collection BidPlaced/);
    await assert.rejects(check({ duplicateSettlement: true }), /Expected one collection AuctionFinalized/);
    await assert.rejects(check({ paid: 61n }), /funded edition bid/);
    await assert.rejects(check({ claimed: false }), /claimed winning bid/);
    await assert.rejects(check({ delivery: owner }), /mint recipient/);
    await assert.rejects(check({ winners: 1 }), /funded edition bid/);
    await assert.rejects(check({ recordedWinners: 1 }), /finalized auction state/);
    await assert.rejects(check({}, { ...hashes, issuance: settlement }), /CollectionMinted/);
    assert.equal(fetch.mock.callCount(), 2);
});
