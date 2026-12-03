import { Interface, ZeroAddress, getAddress, keccak256, toQuantity } from 'ethers';
import { bindCollectionAllowlist, checkCollectionCreation, estimateTestGas } from './deployment-wallet.js';
import { phaseTuple } from './phase-call-review.js';

const launch = new Interface([
    'function owner() view returns (address)', 'function creator() view returns (address)', 'function forge() view returns (address)',
    'function paused() view returns (bool)', 'function configurationLocked() view returns (bool)', 'function phaseCount() view returns (uint256)',
    'function phase(uint256) view returns (' + phaseTuple + ',tuple(uint32 capacity,uint32 consumed,uint256 bids,uint256 clearingPrice,bool closed,bool subscribed))',
    'function addPhase(' + phaseTuple + ')'
]);

export async function reviewNextCollectionPhase(request, creation, rpc) {
    const deployed = await checkCollectionCreation(request, creation.nonce, creation.hash, rpc);
    if (deployed.status !== 'created' || deployed.address !== creation.address) throw new Error('Check the original creation receipt before configuring phases.');
    const address = deployed.address;
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const at = { blockHash: block.hash, requireCanonical: true };
    async function read(name, args = []) {
        const output = await rpc('eth_call', [{ to: address, data: launch.encodeFunctionData(name, args) }, at]);
        return launch.decodeFunctionResult(name, output)[0];
    }
    const [[account], code, owner, creator, forge, paused, locked, count] = await Promise.all([
        rpc('eth_accounts', []), rpc('eth_getCode', [address, at]), read('owner'), read('creator'),
        read('forge'), read('paused'), read('configurationLocked'), read('phaseCount')
    ]);
    if (!account || getAddress(account) !== request.tx.from || creator !== request.tx.from || owner !== creator) {
        throw new Error('The selected wallet must be the current owner and the creator in the reviewed constructor.');
    }
    if (keccak256(code) !== deployed.runtimeHash || forge !== ZeroAddress) throw new Error('The collection code or forge setting differs from the reviewed deployment.');
    const phases = bindCollectionAllowlist(request, address).review.phases;
    if (count > BigInt(phases.length) || (locked && count !== BigInt(phases.length))) throw new Error('The collection has a different number of phases. Configuration is unavailable.');
    const index = Number(count);
    const configs = await Promise.all(phases.slice(0, index).map((_, i) => read('phase', [i])));
    if (configs.some((config, i) => launch.encodeFunctionData('addPhase', [config]) !== phases[i].data)) {
        throw new Error(locked ? 'The collection is already locked and its current phase terms differ from this draft.' : 'A recorded phase differs from this draft. No further configuration can be submitted here.');
    }
    if (locked) return { status: 'locked', index };
    if (paused) throw new Error('The collection is paused. Configuration is unavailable.');
    if (BigInt(block.timestamp) >= BigInt(phases[0].config.start)) throw new Error('The scheduled opening time has passed. These phases can no longer be prepared for launch.');
    const [confirmed, pending] = await Promise.all([
        rpc('eth_getTransactionCount', [creator, at]), rpc('eth_getTransactionCount', [creator, 'pending'])
    ]);
    if (BigInt(confirmed) !== BigInt(pending)) throw new Error('A creator transaction is pending. Wait for its receipt, then check phase progress again.');
    const lock = index === phases.length;
    const tx = { from: creator, to: address, chainId: request.tx.chainId, nonce: toQuantity(confirmed), value: '0x0',
        data: lock ? request.review.lock.data : phases[index].data };
    return { status: lock ? 'lock' : 'add', index, tx, ...await estimateTestGas(tx, rpc) };
}

export async function submitNextCollectionPhase(request, creation, previous, rpc, beforeRequest) {
    const fresh = await reviewNextCollectionPhase(request, creation, rpc);
    if (!fresh.tx || fresh.status !== previous.status || fresh.index !== previous.index || fresh.tx.nonce !== previous.tx.nonce ||
        fresh.tx.to !== previous.tx.to || fresh.tx.data !== previous.tx.data) {
        throw new Error('The phase or creator nonce changed. Check phase progress before reviewing another transaction.');
    }
    beforeRequest();
    const hash = await rpc('eth_sendTransaction', [fresh.tx]);
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('The wallet did not return a hash. Check wallet activity and phase progress.');
    return hash;
}
