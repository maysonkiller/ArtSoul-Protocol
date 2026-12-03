import { AbiCoder, Interface, ZeroAddress, ZeroHash, getAddress, keccak256, toQuantity } from 'ethers';
import { rehearsalCore, rehearsalProtocolTreasury } from '../../config/base-sepolia-rehearsal.js';
import { checkCollectionCreation, estimateTestGas, reviewedDeploymentArtifact } from './deployment-wallet.js';
import { parseEth } from './launch-config.js';
import { phaseTuple } from './phase-call-review.js';

const stateTuple = 'tuple(uint32 capacity,uint32 consumed,uint256 bids,uint256 clearingPrice,bool closed,bool subscribed)';
const abi = new Interface([
    'function phase(uint256) view returns (' + phaseTuple + ',' + stateTuple + ')', 'function phaseCount() view returns (uint256)',
    'function configurationLocked() view returns (bool)', 'function paused() view returns (bool)', 'function forge() view returns (address)',
    'function phaseMints(uint256,address) view returns (uint256)', 'function credits(address) view returns (uint256)',
    'function collectionFirstCollector() view returns (address)', 'function firstCollector(uint256) view returns (address)', 'function ownerOf(uint256) view returns (address)',
    'function bids(uint256,address) view returns (uint256 amount,uint256 sequence,bool winner,bool claimed,bool refundCredited)',
    'function bid(uint256) payable', 'function finalizeAuction(uint256)', 'function claimAuction(uint256,address)',
    'function mintPhase(uint256,uint256,uint256,bytes32[],address) payable', 'function withdrawTo(address)',
    'event BidPlaced(uint256 indexed phaseId,address indexed bidder,uint256 amount,uint256 sequence)',
    'event AuctionFinalized(uint256 indexed phaseId,uint256 clearingPrice,uint256 winners,bool subscribed)',
    'event CollectionMinted(uint256 indexed phaseId,address indexed payer,address indexed recipient,uint256 firstTokenId,uint256 quantity,uint256 unitPrice)',
    'event CreditWithdrawn(address indexed payee,address indexed recipient,uint256 amount)'
]);
const HASH = /^0x[0-9a-f]{64}$/i;
const chain = '0x14a34';

export async function verifyBuyerCollection(issuer, creation, rpc, loadTemplate) {
    if (!issuer || !HASH.test(creation)) throw new Error('This link needs the Base Sepolia collection address and its creation transaction.');
    const address = getAddress(issuer);
    if (address === ZeroAddress || !HASH.test(creation)) throw new Error('This link needs the Base Sepolia collection address and its creation transaction.');
    const tx = await rpc('eth_getTransactionByHash', [creation]);
    if (!tx || tx.to !== null || !tx.input || BigInt(tx.chainId) !== 84532n) throw new Error('The collection creation transaction was not found on Base Sepolia.');
    const creator = getAddress(tx.from);
    const proof = await checkCollectionCreation({ tx: { from: creator, data: tx.input } }, tx.nonce, creation, rpc);
    if (proof.status !== 'created' || proof.address !== address) throw new Error('The receipt does not identify this collection.');
    const artifact = await reviewedDeploymentArtifact(proof.template, loadTemplate);
    const builder = new Interface([artifact.constructor]);
    if (!tx.input.startsWith(artifact.bytecode)) throw new Error('The creation code differs from the reviewed collection template.');
    const args = AbiCoder.defaultAbiCoder().decode(builder.deploy.inputs, '0x' + tx.input.slice(artifact.bytecode.length));
    if (artifact.bytecode + builder.encodeDeploy(args).slice(2) !== tx.input || args.creator_ !== creator ||
        args.protocolReceiver_ !== rehearsalProtocolTreasury || args.registry_ !== rehearsalCore) {
        throw new Error('The constructor uses different creator, protocol treasury or marketplace settings.');
    }
    return { ...proof, creation, creator, name: args.name_, supply: args.maxSupply_, firstWork: proof.template === 'PartnerFirstWorkLaunch' };
}

export async function readBuyerMarket(identity, rpc, account = null) {
    const [chainId, original, block] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', [identity.blockNumber, false]),
        rpc('eth_getBlockByNumber', ['latest', false])]);
    if (BigInt(chainId) !== 84532n || original?.hash !== identity.blockHash || !HASH.test(block?.hash)) throw new Error('Select Base Sepolia and check the collection link again.');
    const at = { blockHash: block.hash, requireCanonical: true };
    const read = async (name, args = []) => abi.decodeFunctionResult(name, await rpc('eth_call', [{ to: identity.address, data: abi.encodeFunctionData(name, args) }, at]));
    const [code, [locked], [count], [forge], [paused]] = await Promise.all([rpc('eth_getCode', [identity.address, at]), read('configurationLocked'), read('phaseCount'), read('forge'), read('paused')]);
    if (keccak256(code) !== identity.runtimeHash || !locked || count !== 2n || forge !== ZeroAddress) throw new Error('This collection has no supported, locked two-phase launch.');
    const [[opening, auction], [mint, sale], [firstCollector]] = await Promise.all([read('phase', [0]), read('phase', [1]), read('collectionFirstCollector')]);
    if (opening.kind !== (identity.firstWork ? 3n : 2n) || !opening.enabled || opening.walletLimit !== 1n ||
        opening.price <= 0n || opening.priceSource !== 0n || opening.fallbackEnabled || opening.merkleRoot !== ZeroHash ||
        mint.kind !== 0n || !mint.enabled || mint.price !== 0n || mint.priceSource !== 1n || mint.fallbackEnabled || mint.merkleRoot !== ZeroHash ||
        (identity.firstWork && (opening.allocation !== 1n || mint.allocation !== identity.supply - 1n))) {
        throw new Error('The locked phases use rules outside these public auction-to-mint formats.');
    }
    const now = BigInt(block.timestamp);
    const market = { opening, auction, mint, sale, paused, now, at, firstCollector: firstCollector === ZeroAddress ? null : firstCollector,
        bidding: !paused && !auction.closed && now >= opening.start && now < opening.end,
        closing: !auction.closed && now >= opening.end,
        minting: !paused && auction.closed && auction.subscribed && !sale.closed && now >= mint.start && now < mint.end && sale.consumed < sale.capacity };
    if (account) {
        const [bid, [credits], [minted]] = await Promise.all([read('bids', [0, account]), read('credits', [account]), read('phaseMints', [1, account])]);
        Object.assign(market, { bid, credits, minted });
    }
    return market;
}

export async function reviewBuyerAction(identity, action, bidText, account, rpc) {
    const [selected] = await rpc('eth_accounts', []);
    if (!selected || getAddress(selected) !== account) throw new Error('The selected account changed. Connect the intended buyer and review again.');
    const market = await readBuyerMarket(identity, rpc, account);
    const { opening, auction, mint, bid, credits } = market;
    let value = 0n, amount = 0n, name, args;
    if (action === 'bid' && market.bidding && !bid.sequence && !(identity.firstWork && account === identity.creator)) {
        value = parseEth(bidText);
        if (value === null || value < opening.price) throw new Error('Enter a funded bid at or above the auction reserve.');
        name = 'bid'; args = [0]; amount = value;
    } else if (action === 'close' && market.closing) {
        name = 'finalizeAuction'; args = [0];
    } else if (action === 'claim' && auction.closed && bid.winner && !bid.claimed) {
        name = 'claimAuction'; args = [0, account]; amount = auction.clearingPrice;
    } else if (action === 'mint' && market.minting && market.minted < mint.walletLimit) {
        name = 'mintPhase'; args = [1, 1, 0, [], account]; amount = value = auction.clearingPrice;
    } else if (action === 'withdraw' && credits > 0n) {
        name = 'withdrawTo'; args = [account]; amount = credits;
    } else throw new Error('This action is unavailable for this account and the current phase. Refresh the collection.');
    const [confirmed, pending] = await Promise.all([rpc('eth_getTransactionCount', [account, market.at]), rpc('eth_getTransactionCount', [account, 'pending'])]);
    if (BigInt(confirmed) !== BigInt(pending)) throw new Error('Wait for your pending wallet transaction before reviewing another action.');
    const tx = { from: account, to: identity.address, chainId: chain, nonce: toQuantity(confirmed), value: toQuantity(value), data: abi.encodeFunctionData(name, args) };
    return { tx, action, bidText, amount: amount.toString(), ...await estimateTestGas(tx, rpc) };
}

export async function submitBuyerAction(identity, previous, rpc, beforeRequest) {
    const next = await reviewBuyerAction(identity, previous.action, previous.bidText, previous.tx.from, rpc);
    if (JSON.stringify(next.tx) !== JSON.stringify(previous.tx) || next.amount !== previous.amount) throw new Error('The wallet or collection terms changed. Review the current action again.');
    beforeRequest();
    const hash = await rpc('eth_sendTransaction', [next.tx]);
    if (!HASH.test(hash)) throw new Error('Check wallet activity for the submitted transaction hash.');
    return hash;
}

export async function confirmBuyerAction(identity, plan, hash, rpc) {
    if (!HASH.test(hash) || BigInt(await rpc('eth_chainId', [])) !== 84532n) throw new Error('Check the transaction hash and Base Sepolia network.');
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (!receipt) return { status: 'pending' };
    const [tx, block] = await Promise.all([rpc('eth_getTransactionByHash', [hash]), rpc('eth_getBlockByNumber', [receipt.blockNumber, false])]);
    if (!tx || !block || !HASH.test(receipt.blockHash) || tx.blockHash !== block.hash || receipt.blockHash !== block.hash ||
        tx.transactionIndex !== receipt.transactionIndex || tx.blockNumber !== block.number || receipt.blockNumber !== block.number ||
        block.transactions?.[Number(BigInt(receipt.transactionIndex))]?.toLowerCase() !== hash.toLowerCase() ||
        tx.hash.toLowerCase() !== hash.toLowerCase() || receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
        getAddress(receipt.to) !== identity.address || getAddress(tx.to) !== identity.address || getAddress(receipt.from) !== plan.tx.from || getAddress(tx.from) !== plan.tx.from ||
        BigInt(tx.chainId) !== 84532n || BigInt(tx.nonce) !== BigInt(plan.tx.nonce) || BigInt(tx.value) !== BigInt(plan.tx.value) ||
        tx.input.toLowerCase() !== plan.tx.data.toLowerCase()) throw new Error('This receipt does not match your reviewed transaction.');
    if (receipt.status === '0x0') return { status: 'reverted' };
    const account = plan.tx.from, amount = BigInt(plan.amount);
    const names = { bid:'BidPlaced', close:'AuctionFinalized', claim:'CollectionMinted', mint:'CollectionMinted', withdraw:'CreditWithdrawn' };
    const event = abi.getEvent(names[plan.action]);
    const matches = receipt.logs.filter(log => !log.removed && log.address.toLowerCase() === identity.address.toLowerCase() && log.topics[0] === event.topicHash);
    if (receipt.status !== '0x1' || matches.length !== 1) throw new Error('The receipt is missing the expected collection event.');
    const args = abi.decodeEventLog(event, matches[0].data, matches[0].topics);
    const mint = plan.action === 'claim' || plan.action === 'mint';
    if ((plan.action === 'bid' && (args.phaseId !== 0n || args.bidder !== account || args.amount !== amount)) ||
        (plan.action === 'close' && args.phaseId !== 0n) ||
        (plan.action === 'withdraw' && (args.payee !== account || args.recipient !== account || args.amount < amount)) ||
        (mint && (args.phaseId !== (plan.action === 'claim' ? 0n : 1n) || args.payer !== account || args.recipient !== account ||
            args.quantity !== 1n || args.unitPrice !== amount))) throw new Error('The collection event does not match your reviewed payment or recipient.');
    if (!mint) return { status: 'confirmed' };
    const at = { blockHash: receipt.blockHash, requireCanonical: true };
    const [collector, owner] = await Promise.all(['firstCollector', 'ownerOf'].map(async name => {
        const output = await rpc('eth_call', [{ to: identity.address, data: abi.encodeFunctionData(name, [args.firstTokenId]) }, at]);
        return abi.decodeFunctionResult(name, output)[0];
    }));
    if (collector !== account || owner === ZeroAddress) throw new Error('Ownership at the confirmed block could not be verified.');
    return { status: 'confirmed', tokenId: args.firstTokenId.toString(), collector, owner };
}
