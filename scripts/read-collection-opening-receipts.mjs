import { Interface, ZeroAddress, ZeroHash, isHexString, keccak256 } from 'ethers';
import { checkReceipt, decodeReceiptLog, verifyTransactionPosition } from '../src/indexer/settlement-receipt.js';
import { confirmFinalizedBlock } from './verify-treasury-safes.mjs';

const events = new Interface([
    'event ConfigurationLocked(bytes32 indexed commitment,uint256 chainId)',
    'event BidPlaced(uint256 indexed phaseId,address indexed bidder,uint256 amount,uint256 sequence)',
    'event AuctionFinalized(uint256 indexed phaseId,uint256 clearingPrice,uint256 winners,bool subscribed)',
    'event CollectionMinted(uint256 indexed phaseId,address indexed payer,address indexed recipient,uint256 firstTokenId,uint256 quantity,uint256 unitPrice)',
    'event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)'
]);

async function readCollectionReceipt(rpc, head, address, runtimeHash, hash) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (!receipt || !isHexString(receipt.blockHash, 32) || receipt.blockHash.toLowerCase() === ZeroHash) {
        throw new Error('Missing collection receipt block');
    }
    const block = { number: receipt.blockNumber, hash: receipt.blockHash.toLowerCase() };
    const header = await confirmFinalizedBlock(rpc, head, block);
    checkReceipt(receipt, { blockNumber: header.number, blockHash: block.hash }, hash, 'collection');
    verifyTransactionPosition(receipt, header, hash);
    const code = await rpc('eth_getCode', [address, { blockHash: block.hash, requireCanonical: true }]);
    if (code === '0x' || keccak256(code) !== runtimeHash.toLowerCase()) throw new Error('Collection receipt runtime differs from the reviewed deployment.');
    return receipt;
}

function findCollectionEvent(address, receipt, name, indexed) {
    const topics = events.encodeFilterTopics(name, indexed);
    const logs = receipt.logs.filter(log => log.address?.toLowerCase() === address.toLowerCase() &&
        topics.every((topic, i) => topic === null || log.topics?.[i]?.toLowerCase() === topic));
    if (logs.length !== 1) throw new Error('Expected one collection ' + name + ' in the supplied receipt');
    return decodeReceiptLog(events, name, logs[0], receipt);
}

function location(receipt, index) {
    return { blockHash: receipt.blockHash.toLowerCase(), blockNumber: BigInt(receipt.blockNumber).toString(),
        transactionHash: receipt.transactionHash.toLowerCase(), transactionIndex: BigInt(receipt.transactionIndex).toString(),
        logIndex: index };
}

function precedes(first, second) {
    const height = BigInt(first.blockNumber), next = BigInt(second.blockNumber);
    if (height !== next) return height < next;
    if (first.blockHash !== second.blockHash || first.logIndex >= second.logIndex) return false;
    return first.transactionHash === second.transactionHash || BigInt(first.transactionIndex) < BigInt(second.transactionIndex);
}

export async function readCollectionLockReceipt(rpc, head, address, runtimeHash, chainId, hash, commitment) {
    const receipt = await readCollectionReceipt(rpc, head, address, runtimeHash, hash);
    const locked = findCollectionEvent(address, receipt, 'ConfigurationLocked', []);
    if (locked.args.chainId !== BigInt(chainId) || locked.args.commitment !== commitment) {
        throw new Error('The collection locked different phase terms or identified a different chain.');
    }
    return location(receipt, locked.index);
}

// The reviewed state and both receipts must belong to the same finalized chain.
export async function readCollectionOpeningReceipts(rpc, head, address, runtimeHash, work, hashes) {
    const transactionHashes = [hashes.settlement, hashes.issuance].map(hash => {
        if (!isHexString(hash, 32) || hash.toLowerCase() === ZeroHash) throw new Error('Supply both mined collection transaction hashes.');
        return hash.toLowerCase();
    });
    const [settlementHash, issuanceHash] = transactionHashes;
    const [settlement, issuance = settlement] = await Promise.all([...new Set(transactionHashes)].map(
        hash => readCollectionReceipt(rpc, head, address, runtimeHash, hash)));
    const find = (receipt, name, indexed) => findCollectionEvent(address, receipt, name, indexed);
    const paid = find(settlement, 'AuctionFinalized', [0]);
    const issued = find(issuance, 'CollectionMinted', [0]);
    const mint = find(issuance, 'Transfer', [ZeroAddress, null, 1]);
    const settlementHeight = BigInt(settlement.blockNumber), issuanceHeight = BigInt(issuance.blockNumber);
    if (settlementHeight > issuanceHeight || (settlementHeight === issuanceHeight &&
        (settlement.blockHash.toLowerCase() !== issuance.blockHash.toLowerCase() || paid.index >= mint.index ||
        (settlementHash !== issuanceHash && BigInt(settlement.transactionIndex) >= BigInt(issuance.transactionIndex))))) {
        throw new Error('Collection settlement must precede the opening mint.');
    }
    if (!paid.args.subscribed || paid.args.winners !== 1n || paid.args.clearingPrice !== work.price ||
        issued.args.unitPrice !== work.price || issued.args.payer !== work.firstCollector ||
        issued.args.firstTokenId !== 1n || issued.args.quantity !== 1n || issued.args.recipient === ZeroAddress ||
        mint.args.to !== issued.args.recipient || mint.index >= issued.index) {
        throw new Error('The funded opening, NFT delivery and issued collection state disagree.');
    }
    return { settlement: location(settlement, paid.index), issuance: location(issuance, issued.index),
        mintLogIndex: mint.index, mintRecipient: issued.args.recipient };
}

export async function readEditionOpeningReceipts(rpc, head, address, runtimeHash, edition, hashes) {
    const { tokenId, payer, recipient, allocation, reserve, bidAmount, sequence, lock } = edition;
    const requested = [hashes.bid, hashes.settlement, hashes.issuance];
    if (requested.some(hash => !isHexString(hash, 32) || hash.toLowerCase() === ZeroHash)) {
        throw new Error('Supply the mined edition bid, settlement and mint transaction hashes.');
    }
    const [bidTx, paidTx, mintTx] = await Promise.all(requested.map(hash =>
        readCollectionReceipt(rpc, head, address, runtimeHash, hash.toLowerCase())));
    const bid = findCollectionEvent(address, bidTx, 'BidPlaced', [0, payer]);
    const paid = findCollectionEvent(address, paidTx, 'AuctionFinalized', [0]);
    const issued = findCollectionEvent(address, mintTx, 'CollectionMinted', [0, payer]);
    const transfer = findCollectionEvent(address, mintTx, 'Transfer', [ZeroAddress, null, tokenId]);
    const bidAt = location(bidTx, bid.index), paidAt = location(paidTx, paid.index), mintAt = location(mintTx, transfer.index);
    if (!precedes(lock, bidAt) || !precedes(bidAt, paidAt) || !precedes(paidAt, mintAt) || transfer.index >= issued.index) {
        throw new Error('Edition lock, funded bid, settlement and token delivery are out of order.');
    }
    const { winners, clearingPrice, subscribed } = paid.args;
    if (bid.args.amount !== bidAmount || bid.args.sequence !== sequence || sequence === 0n ||
        winners < 1n || winners > allocation || subscribed !== (winners === allocation) ||
        clearingPrice < reserve || bidAmount < clearingPrice || (!subscribed && clearingPrice !== reserve)) {
        throw new Error('The funded edition bid and settled auction price disagree.');
    }
    if (issued.args.firstTokenId !== tokenId || issued.args.quantity !== 1n || issued.args.unitPrice !== clearingPrice ||
        issued.args.recipient !== recipient || transfer.args.to !== recipient) {
        throw new Error('The issued edition, unit price or mint recipient differs from the reviewed delivery.');
    }
    return { bid: bidAt, settlement: paidAt, issuance: location(mintTx, issued.index), mintLogIndex: transfer.index,
        mintRecipient: recipient, winners: Number(winners), subscribed, bidWei: bidAmount.toString(), unitPriceWei: clearingPrice.toString() };
}
