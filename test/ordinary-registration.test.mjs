import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, MaxUint256, toQuantity } from 'ethers';
import { readOrdinaryRegistration } from '../src/indexer/nft-deployment-proof.js';
import { verifyPairReading } from '../scripts/read-reviewed-ordinary-pair.mjs';
import { ingestOrdinaryReceipt } from '../scripts/read-ordinary-receipt.mjs';
import { registrationFixture } from './helpers/ordinary-registration-postgres.mjs';
import { discoverOrdinaryRegistrations } from '../scripts/read-ordinary-registration-range.mjs';

test('registration intake preserves exact Solidity URI bytes and requires one canonical event and the same stored work', async () => {
    const read = (options = {}) => {
        const f = registrationFixture(91, options);
        return verifyPairReading(f.pair, f.location, f.providers, readOrdinaryRegistration);
    };
    for (const metadata of ['0x6100ff', '0x' + '7f'.repeat(2048)]) {
        const proof = await read({metadata});
        assert.equal(proof.artworkId, String(MaxUint256));
        assert.equal(proof.metadataUriHex, metadata);
        assert.equal(proof.logIndex, 0);
        assert.equal(proof.rpcReadings, 2);
    }
    await assert.rejects(read({metadata:'0x'}), /Invalid ordinary registration event/);
    await assert.rejects(read({metadata:'0x' + '7f'.repeat(2049)}), /Invalid ordinary registration event/);
    await assert.rejects(read({workMetadata:'0x616263'}), /finalized work disagree/);
    await assert.rejects(read({logs: l => [l, l]}), /ambiguous/);
    await assert.rejects(read({logs: l => [{...l,removed:true}]}), /log position/);
    await assert.rejects(read({logs: l => [{...l,address:'0x' + '2'.repeat(40)}]}), /ambiguous/);
    await assert.rejects(read({logs: l => [{...l,data:l.data + '00'}]}), /Invalid ordinary registration event/);
    const f = registrationFixture(91), other = registrationFixture(91, {metadata:'0x62'});
    const noDatabase = {connect: () => assert.fail('Contradictory readings must stop before database access')};
    await assert.rejects(ingestOrdinaryReceipt('registration', noDatabase, f.pair, f.location,
        [f.providers[0], other.providers[1]]), /disagree/);
    await assert.rejects(ingestOrdinaryReceipt('registration', noDatabase, f.pair, f.location,
        [f.providers[0], f.providers[0]]), /independent/);
});

test('finalized range discovery verifies every increment in workCount and the original registration receipt', async () => {
    const f = registrationFixture(91);
    const height = f.location.blockNumber;
    const previousHash = '0x' + '35'.repeat(32);
    const abi = new Interface(['function workCount() view returns (uint256)',
        'event ArtworkRegistered(uint256 indexed artworkId,address indexed creator,string metadataURI)']);
    function providers({ missing = false, foreign = false, wrongReceipt = false, empty = false, notFinalized = false } = {}) {
        return f.providers.map((base, index) => Object.assign(async (method, params) => {
            if (method === 'eth_getBlockByNumber' && params[0] === toQuantity(height - 1)) {
                return { number: toQuantity(height - 1), hash: previousHash };
            }
            if (method === 'eth_getBlockByNumber' && params[0] === 'finalized' && notFinalized) {
                return { number: toQuantity(height - 1), hash: previousHash };
            }
            if (method === 'eth_getCode' && params[1].blockHash === previousHash) return '0x6001';
            if (method === 'eth_call' && params[0].data === abi.encodeFunctionData('workCount')) {
                const count = params[1].blockHash === previousHash && !empty ? MaxUint256 - 1n : MaxUint256;
                assert.equal(params[0].to, f.pair.coreAddress);
                assert.equal(params[1].requireCanonical, true);
                return abi.encodeFunctionResult('workCount', [count]);
            }
            if (method === 'eth_getLogs') {
                assert.deepEqual(params, [{ address: f.pair.coreAddress, topics: [abi.getEvent('ArtworkRegistered').topicHash],
                    fromBlock: toQuantity(height), toBlock: toQuantity(height) }]);
                if (missing || empty) return [];
                const receipt = await base('eth_getTransactionReceipt', [f.location.transactionHash]);
                return [{ ...receipt.logs[0], removed: false,
                    ...(foreign && index === 1 && { address: f.pair.nftAddress }),
                    ...(wrongReceipt && { logIndex: '0x1' }) }];
            }
            return base(method, params);
        }, { origin: base.origin }));
    }
    const read = (settings, predecessor = previousHash) => discoverOrdinaryRegistrations(f.pair, height, height, providers(settings), predecessor);
    const found = await read({});
    assert.equal(found.rpcReadings, 2);
    assert.equal(found.workCountBefore, String(MaxUint256 - 1n));
    assert.equal(found.workCountAfter, String(MaxUint256));
    assert.equal(found.registrations.length, 1);
    assert.equal(found.registrations[0].artworkId, String(MaxUint256));
    assert.equal(found.registrations[0].transactionHash, f.location.transactionHash);
    assert.equal(found.registrations[0].logIndex, f.location.logIndex);
    assert.equal(found.registrations[0].metadataUriHex, '0x6100ff');
    assert.deepEqual((await read({ empty: true })).registrations, []);
    await assert.rejects(read({ missing: true }), /count differs/);
    await assert.rejects(read({ foreign: true }), /Invalid registration log/);
    await assert.rejects(read({ wrongReceipt: true }), /ambiguous ordinary registration/);
    await assert.rejects(read({ notFinalized: true }), /not finalized/);
    await assert.rejects(read({}, '0x' + '22'.repeat(32)), /predecessor/);
    await assert.rejects(discoverOrdinaryRegistrations(f.pair, height, height + 1000, []), /1 to 1000/);
});

test('only a well-formed earlier finalized header retries registration without persisting an incomplete proof', async () => {
    const f = registrationFixture(91), h = f.location.blockNumber;
    const older = {number:toQuantity(h-1),hash:'0x'+'31'.repeat(32)};
    const noDatabase = {connect:() => assert.fail('an unverified registration cannot be written')};
    for (const [header,code,retryable] of [
        [older,'FINALIZED_HEAD_BEHIND',true],
        [{...older,hash:'invalid'},'INVALID_FINALIZED_HEADER',false],
        [{...older,hash:'0x'+'0'.repeat(64)},'INVALID_FINALIZED_HEADER',false],
        [{...older,number:'-1'},'INVALID_FINALIZED_HEADER',false],
        [{...older,number:toQuantity(h)},'FINALIZED_HASH_MISMATCH',false]
    ]) {
        const providers = f.providers.map(base => async (method,params) => method==='eth_getBlockByNumber' && params[0]==='finalized'
            ? header : base(method,params));
        await assert.rejects(ingestOrdinaryReceipt('registration',noDatabase,f.pair,f.location,providers),
            error => error.code===code && (error.retryable === true) === retryable);
    }
});
