import { Interface, formatEther, keccak256 } from 'ethers';
import { selectedWallet } from './ordinary-credit.js';

// This fixed deployment remains accessible when the publishing wallet selects another Core.
export const archivedCore = '0x43368f7e2d5f11f4b7e11928d66d3f4a5a4e4cef';
const codeHash = '0xa5409acf771b939445714ede5c8aeeb6db4567a5c759beec807f17f83f874d8b';
const abi = new Interface(['function pendingWithdrawals(address) view returns (uint256)', 'function withdraw()']);
const withdraw = abi.encodeFunctionData('withdraw');
const hexHash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value) && !/^0x0+$/i.test(value);
const quantity = value => typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value);

async function checkCode(provider, at) {
    const code = await provider.request({ method: 'eth_getCode', params: [archivedCore, at] });
    if (keccak256(code) !== codeHash) throw new Error('The earlier auction contract could not be verified.');
}

export async function readArchivedCredit(provider, wallet) {
    await selectedWallet(provider, wallet);
    await checkCode(provider, 'latest');
    const raw = await provider.request({ method: 'eth_call', params: [
        { to: archivedCore, data: abi.encodeFunctionData('pendingWithdrawals', [wallet]) }, 'latest'] });
    const [credit] = abi.decodeFunctionResult('pendingWithdrawals', raw);
    await selectedWallet(provider, wallet);
    return { expectedWallet: wallet.toLowerCase(), expectedCoreAddress: archivedCore, expectedChainId: 84532,
        expectedCreditWei: credit.toString(), amount: formatEther(credit) };
}

export async function requestArchivedWithdrawal(provider, wallet, quote, isCurrent) {
    const fresh = await readArchivedCredit(provider, wallet);
    if (!quote || quote.expectedCoreAddress !== archivedCore || quote.expectedChainId !== 84532 ||
        quote.expectedWallet !== fresh.expectedWallet || fresh.expectedCreditWei === '0' || quote.expectedCreditWei !== fresh.expectedCreditWei) {
        throw new Error('Review the current withdrawable credit.');
    }
    const nonces = await Promise.all(['latest', 'pending'].map(at => provider.request({ method: 'eth_getTransactionCount', params: [wallet, at] })));
    if (!nonces.every(quantity) || nonces[0] !== nonces[1]) throw new Error('Wait for your pending wallet transaction before withdrawing.');
    const nonce = nonces[0];
    await selectedWallet(provider, wallet);
    if (!isCurrent()) throw new Error('The credit review expired. Check your credit again.');
    const hash = await provider.request({ method: 'eth_sendTransaction', params: [{
        chainId: '0x14a34', from: wallet, to: archivedCore, data: withdraw, value: '0x0', nonce
    }] });
    if (!hexHash(hash)) throw new Error('Check wallet activity for the submitted transaction hash.');
    return { hash: hash.toLowerCase(), nonce };
}

export async function archivedWithdrawalStatus(provider, wallet, pending) {
    if (!hexHash(pending?.hash) || !quantity(pending.nonce)) throw new Error('Invalid earlier auction withdrawal reference.');
    await selectedWallet(provider, wallet);
    const { hash, nonce } = pending;
    const readReceipt = () => provider.request({ method: 'eth_getTransactionReceipt', params: [hash] });
    let receipt = await readReceipt();
    if (!receipt) {
        const finalized = await provider.request({ method: 'eth_getTransactionCount', params: [wallet, 'finalized'] });
        await selectedWallet(provider, wallet);
        if (!quantity(finalized) || BigInt(finalized) <= BigInt(nonce)) return 'pending';
        receipt = await readReceipt();
        if (!receipt) return 'replaced';
    }
    if (!hexHash(receipt.blockHash) || !quantity(receipt.blockNumber) || !quantity(receipt.transactionIndex)) {
        throw new Error('This receipt does not match your earlier auction withdrawal.');
    }
    const [tx, block] = await Promise.all([
        provider.request({ method: 'eth_getTransactionByHash', params: [hash] }),
        provider.request({ method: 'eth_getBlockByNumber', params: [receipt.blockNumber, false] }),
        checkCode(provider, receipt.blockNumber)
    ]);
    const recipient = wallet.toLowerCase();
    if (block?.hash !== receipt.blockHash || block.number !== receipt.blockNumber ||
        block.transactions?.[Number(BigInt(receipt.transactionIndex))]?.toLowerCase() !== hash ||
        receipt.transactionHash?.toLowerCase() !== hash || receipt.from?.toLowerCase() !== recipient || receipt.to?.toLowerCase() !== archivedCore ||
        tx?.hash?.toLowerCase() !== hash || tx.blockHash !== receipt.blockHash || tx.blockNumber !== receipt.blockNumber ||
        tx.transactionIndex !== receipt.transactionIndex || tx.from?.toLowerCase() !== recipient || tx.to?.toLowerCase() !== archivedCore ||
        tx.chainId !== '0x14a34' || tx.nonce !== nonce || tx.input?.toLowerCase() !== withdraw || tx.value !== '0x0' ||
        !['0x0','0x1'].includes(receipt.status)) throw new Error('This receipt does not match your earlier auction withdrawal.');
    await selectedWallet(provider, wallet);
    // This Core emits no withdrawal log. Verified code pays msg.sender its full credit or reverts.
    return receipt.status === '0x1' ? 'confirmed' : 'reverted';
}
