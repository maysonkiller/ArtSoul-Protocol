import assert from 'node:assert/strict';
import test from 'node:test';
import { Interface, ZeroAddress, keccak256 } from 'ethers';
import { createFirstArtworkDraft } from '../src/features/collections/launch-config.js';
import { expectedPhaseCommitment, prepareDeploymentReview, preparePhaseCallReview } from '../src/features/collections/phase-call-review.js';
import { checkCollectionPhaseLock } from '../scripts/check-collection-phase-lock.mjs';

function ready() {
    const draft = createFirstArtworkDraft();
    Object.assign(draft, { name: 'Studio', description: 'A test series.', maxSupply: 3, holderRights: 'Personal display.' });
    draft.media.metadataBaseURI = 'ipfs://fixture/';
    Object.assign(draft.phases[0], { allocation: 1, startAt: '2027-01-01T03:00:00+03:00', endAt: '2027-01-02T00:00:00Z' });
    draft.phases[0].pricing.priceEth = '0.010000000000000001';
    Object.assign(draft.phases[1], { allocation: 2, startAt: '2027-01-02T00:00:00Z', endAt: '2027-01-03T00:00:00Z' });
    return draft;
}

test('phase call downloads preserve exact reserve, UTC times and reviewed format', () => {
    const draft = ready();
    const review = preparePhaseCallReview(JSON.stringify(draft));
    assert.equal(review.phases[0].config.price, '10000000000000001');
    assert.equal(review.phases[0].config.start, 1798761600);
    assert.equal(review.phases[1].config.priceSource, 1);
    assert.equal(review.phases[1].config.fallbackEnabled, false);
    for (const change of [d => { d.chainId = 8453; }, d => { d.crafting.enabled = true; },
        d => { d.phases[1].pricing.sourcePhaseId = ''; }, d => { d.phases[1].eligibility.kind = 'genesis'; },
        d => { d.phases[1].pricing.fallback = 'fixed'; }, d => { d.phases[1].allocation = 9; },
        d => { d.phases[0].startAt = '2027-01-01T00:00:00.001Z'; }]) {
        const invalid = ready();
        change(invalid);
        assert.throws(() => preparePhaseCallReview(JSON.stringify(invalid)));
    }
});

test('deployment review requires explicit author terms and accepts legacy drafts for phase review', () => {
    const draft = ready();
    draft.phases.forEach((phase, index) => {
        const start = Date.UTC(new Date().getUTCFullYear() + 1, 0, index + 1);
        phase.startAt = new Date(start).toISOString();
        phase.endAt = new Date(start + 86400000).toISOString();
    });
    const prepare = () => prepareDeploymentReview(JSON.stringify(draft));
    assert.ok(preparePhaseCallReview(JSON.stringify(draft)).lock);
    assert.throws(prepare, /symbol/);
    draft.deploymentReview = {symbol: 'ART', creator: ZeroAddress};
    assert.throws(prepare, /non-zero creator/);
    draft.deploymentReview.creator = '0x' + '1'.repeat(40);
    assert.equal(prepare().status, 'unsigned-review');
    delete draft.launchTemplate;
    draft.phases[0].mechanism = 'uniform-auction';
    draft.creatorEarnings.bps = 0;
    assert.throws(prepare, /non-zero royalty receiver/);
    const receiver = '0x' + '2'.repeat(40);
    draft.creatorEarnings = {bps: 550, recipients: [{address: receiver, bps: 550}]};
    draft.deploymentReview.royaltyReceiver = '0x' + '3'.repeat(40);
    const inputs = Object.fromEntries(prepare().constructorInputs.map(({name, value}) => [name, value]));
    assert.equal(inputs.royaltyReceiver_, receiver);
    assert.equal(inputs.royaltyBps_, 550);
    draft.phases[0].startAt = '2000-01-01T00:00:00Z';
    assert.throws(prepare, /future opening time/);
    draft.chainId = 8453;
    assert.throws(prepare, /Base Sepolia/);
    draft.deploymentReview = {symbol: {}};
    assert.throws(prepare, /Malformed deployment review/);
});

test('two finalized nodes must identify the same original phase commitment on the reviewed collection', async () => {
    const draft = JSON.stringify(ready()), review = preparePhaseCallReview(draft);
    const address = '0x' + '1'.repeat(40), code = '0x6020', runtime = keccak256(code);
    const lock = '0x' + '2'.repeat(64), blockHash = '0x' + '3'.repeat(64);
    const block = { number: '0x10', hash: blockHash, transactions: [lock] };
    const at = { blockNumber: block.number, transactionHash: lock, blockHash, transactionIndex: '0x0' };
    const commitment = expectedPhaseCommitment(84532, address, review.phases);
    const event = new Interface(['event ConfigurationLocked(bytes32 indexed commitment,uint256 chainId)']);
    const views = new Interface(['function name() view returns (string)', 'function maxSupply() view returns (uint32)']);
    const log = { ...at, address, ...event.encodeEventLog('ConfigurationLocked', [commitment, 84532]), logIndex: '0x0' };
    const receipt = { ...at, status: '0x1', logs: [log] };
    const node = (name = 'Studio', supply = 3) => async (method, params) => {
        if (method === 'eth_chainId') return '0x14a34';
        if (method === 'eth_getBlockByNumber') {
            if (params[0] === 'finalized') return { number: '0x20', hash: '0x' + '4'.repeat(64) };
            assert.deepEqual(params, [block.number, false]);
            return block;
        }
        if (method === 'eth_getCode') {
            assert.deepEqual(params, [address, { blockHash, requireCanonical: true }]);
            return code;
        }
        if (method === 'eth_call') {
            const [call, atBlock] = params;
            assert.equal(call.to, address);
            assert.deepEqual(atBlock, { blockHash, requireCanonical: true });
            const getter = views.parseTransaction(call).name;
            return views.encodeFunctionResult(getter, [getter === 'name' ? name : supply]);
        }
        assert.equal(method, 'eth_getTransactionReceipt');
        assert.deepEqual(params, [lock]);
        return receipt;
    };
    const check = providers => checkCollectionPhaseLock(draft, address, runtime, lock, providers);
    const result = await check([node(), node()]);
    assert.equal(result.receipt.transactionHash, lock);
    assert.equal(result.collectionName, review.collectionName);
    assert.equal(result.maxSupply, review.maxSupply);
    await assert.rejects(check([node('Different'), node('Different')]), /collection name differs/);
    await assert.rejects(check([node(), node('Studio', 4)]), /maximum supply differs/);
    const rpc = node();
    await assert.rejects(check([rpc, rpc]), /independent RPC/);
    await assert.rejects(check([rpc, async (method, params) => method === 'eth_getCode' ? '0x60' : rpc(method, params)]), /runtime differs/);
    await assert.rejects(check([rpc, async (method, params) => method === 'eth_chainId' ? '0x1' : rpc(method, params)]), /Wrong RPC chain/);
    await assert.rejects(check([rpc, async (method, params) => method === 'eth_getTransactionReceipt'
        ? { ...receipt, logs: [{ ...log, logIndex: '0x1' }] } : rpc(method, params)]), /disagree/);
    await assert.rejects(checkCollectionPhaseLock(draft, ZeroAddress, runtime, lock, [node(), node()]), /collection address/);
    log.removed = true;
    await assert.rejects(check([node(), node()]), /log position/);
});
