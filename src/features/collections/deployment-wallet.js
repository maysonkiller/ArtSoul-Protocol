import { Interface, formatEther, getAddress, getCreateAddress, id, keccak256, toQuantity } from 'ethers';
import { rehearsalCore, rehearsalCoreHash, rehearsalProtocolTreasury } from '../../config/base-sepolia-rehearsal.js';
import { reviewedCollectionCode } from '../../api/collection-frame-runtime.js';
import { phaseTuple, prepareDeploymentReview } from './phase-call-review.js';
import { createAllowlistManifest, parseAllowlistMembers } from './allowlist.js';

const templates = {
    CollectionLaunch: '0xe50e998ca57821ebdb20d7bdfd1c78d8d4e14f58351402d573c085599fd23b29',
    PartnerFirstWorkLaunch: '0xd7a254e7d5e25f6e506bf95a87c7d0f74fbe7af7ee214f84b49599f135ef9088'
};
const registry = new Interface(['function protocolTreasury() view returns (address)']);
const HASH = /^0x[0-9a-f]{64}$/i;

export async function reviewedDeploymentArtifact(name, loadTemplate) {
    const artifact = await loadTemplate(name);
    if (!Object.hasOwn(templates, name) || id(JSON.stringify(artifact)) !== templates[name]) throw new Error('The deployment artifact differs from the reviewed build.');
    return artifact;
}

export async function collectionDeploymentRequest(draftJson, loadTemplate) {
    // Historical drafts must still identify their creation receipt. Wallet preparation checks the current block time.
    const review = prepareDeploymentReview(draftJson, { checkOpeningTime: false });
    const artifact = await reviewedDeploymentArtifact(review.template, loadTemplate);
    const abi = new Interface([artifact.constructor]);
    const data = artifact.bytecode + abi.encodeDeploy(review.constructorInputs.map(input => input.value)).slice(2);
    const sender = review.constructorInputs.find(input => input.name === 'creator_').value;
    const terms = [review.chainId, data, review.phases.map(phase => phase.data)];
    const eligibility = review.allowlistStatus ? JSON.parse(draftJson).phases[0].eligibility : null;
    const memberText = eligibility?.memberText;
    if (memberText) terms.push(review.phases[0].config, parseAllowlistMembers(memberText));
    const key = 'artsoul_collection_creation_' + id(JSON.stringify(terms));
    return { key, review, memberText, manifestCollection: eligibility?.manifestCollection, manifestRoot: eligibility?.manifestRoot,
        tx: { from: sender, chainId: '0x14a34', value: '0x0', data } };
}

export function bindCollectionAllowlist(request, collection) {
    if (!request.memberText) return request;
    const manifest = createAllowlistManifest(collection, request.memberText);
    if (request.manifestCollection && (manifest.collection !== getAddress(request.manifestCollection) || manifest.root !== request.manifestRoot)) {
        throw new Error('The restored manifest belongs to a different collection or wallet list. Check the original creation hash.');
    }
    const [phase] = request.review.phases;
    const config = { ...phase.config, merkleRoot: manifest.root };
    const data = new Interface(['function addPhase(' + phaseTuple + ')']).encodeFunctionData('addPhase', [config]);
    return { ...request, manifest, review: { ...request.review, allowlistStatus: 'Bound to the verified collection', phases: [{ ...phase, config, data }] } };
}

async function checkChain(rpc) {
    if (BigInt(await rpc('eth_chainId', [])) !== 84532n) throw new Error('Select Base Sepolia (84532) in your wallet and review again.');
}

export async function estimateCollectionCreation(request, rpc) {
    if (request.manifestCollection) throw new Error('This allowlist belongs to an existing collection. Restore it using its original creation transaction hash.');
    await checkChain(rpc);
    const [account] = await rpc('eth_accounts', []);
    if (!account || getAddress(account) !== request.tx.from) throw new Error('Select the creator wallet entered in this review.');
    const [senderCode, code, output] = await Promise.all([rpc('eth_getCode', [account, 'latest']), rpc('eth_getCode', [rehearsalCore, 'finalized']),
        rpc('eth_call', [{ to: rehearsalCore, data: registry.encodeFunctionData('protocolTreasury') }, 'finalized'])]);
    if (senderCode !== '0x') throw new Error('Direct contract creation requires a standard test wallet account. This rehearsal cannot predict a smart account’s deployment address.');
    if (keccak256(code) !== rehearsalCoreHash || registry.decodeFunctionResult('protocolTreasury', output)[0] !== rehearsalProtocolTreasury) {
        throw new Error('The finalized marketplace registry or its treasury differs from the reviewed deployment.');
    }
    if (request.review.phases[0].config.start <= Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp))) {
        throw new Error('The opening time has passed on Base Sepolia. Choose a future start and review again.');
    }
    const nonce = toQuantity(await rpc('eth_getTransactionCount', [request.tx.from, 'pending']));
    return { nonce, address: getCreateAddress({ from: request.tx.from, nonce }), ...await estimateTestGas({ ...request.tx, nonce }, rpc) };
}

export async function estimateTestGas(tx, rpc) {
    const [gas, price] = await Promise.all([rpc('eth_estimateGas', [tx]), rpc('eth_gasPrice', [])]);
    if (BigInt(gas) <= 0n || BigInt(price) <= 0n) throw new Error('The wallet could not estimate the test gas.');
    return { gas: BigInt(gas).toString(), gasCost: formatEther(BigInt(gas) * BigInt(price)) };
}

export async function submitCollectionCreation(request, estimate, rpc, beforeRequest) {
    const fresh = await estimateCollectionCreation(request, rpc);
    if (fresh.nonce !== estimate.nonce) throw new Error('The creator wallet has started another transaction. Review the new deployment address.');
    beforeRequest();
    // Pin the reviewed chain and sender nonce so retrying the same request cannot create a second collection.
    const hash = await rpc('eth_sendTransaction', [{ ...request.tx, nonce: fresh.nonce }]);
    if (!HASH.test(hash)) throw new Error('The wallet did not return a transaction hash. Check wallet activity before continuing.');
    return hash;
}

export async function checkCollectionCreation(request, nonce, hash, rpc) {
    if (!HASH.test(hash)) throw new Error('Enter the public creation transaction hash.');
    await checkChain(rpc);
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (!receipt) return { status: 'pending' };
    const tx = await rpc('eth_getTransactionByHash', [hash]);
    const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
    if (!tx || !block || !HASH.test(receipt.blockHash) || block.hash !== receipt.blockHash || tx.blockHash !== block.hash ||
        block.number !== receipt.blockNumber || tx.blockNumber !== block.number || tx.transactionIndex !== receipt.transactionIndex ||
        block.transactions?.[Number(BigInt(receipt.transactionIndex))]?.toLowerCase() !== hash.toLowerCase() ||
        receipt.to !== null || getAddress(receipt.from) !== request.tx.from ||
        tx.hash.toLowerCase() !== hash.toLowerCase() || receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
        tx.to !== null || BigInt(tx.chainId) !== 84532n || getAddress(tx.from) !== request.tx.from ||
        BigInt(tx.value) !== 0n || BigInt(tx.nonce) !== BigInt(nonce) || tx.input.toLowerCase() !== request.tx.data.toLowerCase()) {
        throw new Error('This receipt does not match the reviewed creator, network and constructor.');
    }
    if (receipt.status === '0x0') return { status: 'reverted' };
    const address = getCreateAddress({ from: request.tx.from, nonce });
    if (receipt.status !== '0x1' || !receipt.contractAddress || getAddress(receipt.contractAddress) !== address) throw new Error('Unexpected collection address in the creation receipt.');
    const runtime = await rpc('eth_getCode', [address, { blockHash: receipt.blockHash, requireCanonical: true }]);
    const matched = reviewedCollectionCode(runtime);
    if (!matched) throw new Error('The deployed code differs from the reviewed collection contracts.');
    return { status: 'created', address, runtimeHash: matched.hash, template: matched.name, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber };
}
