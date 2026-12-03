import { readAuctionCreationWallet } from './auction-creation.js';
import { parseUserEthAmount } from './eth-amount.js';

const address = value => String(value || '').toLowerCase();
const hash = value => /^0x[0-9a-f]{64}$/i.test(value);

export function isSelectedRegistration(contracts, work, routeId, routeIssuer) {
    const issuer = contracts?.getConfiguredOrdinaryIssuer?.();
    return Boolean(issuer && work && ['ordinary_artwork_receipts', 'v41_projection'].includes(work.source) &&
        work.chain_id === 84532 && /^[1-9]\d{0,77}$/.test(work.artwork_id) && work.id === routeId &&
        routeId === 'v41:84532:' + work.artwork_id && !work.minted && !work.token_id && !work.moderation_hidden &&
        ['core_address', 'nft_address'].every(key => address(routeIssuer?.[key]) === issuer[key] && address(work[key]) === issuer[key]) &&
        /^0x[0-9a-f]{40}$/i.test(work.creator) && hash(work.transaction_hash) &&
        Number.isSafeInteger(work.block_number) && work.block_number > 0 &&
        Number.isSafeInteger(work.registration_log_index) && work.registration_log_index >= 0);
}

async function freshAuction(contracts, work, scope) {
    const {coreContract: core, nftContract: nft, provider} = contracts;
    contracts.checkWalletIssuer(scope, core, true);
    if (!contracts.ordinaryIssuer) throw new Error('The active auction contracts changed.');
    const readBlock = tag => provider.send('eth_getBlockByNumber', [tag, false]);
    const [receipt, canonical, finalized, head] = await Promise.all([
        provider.send('eth_getTransactionReceipt', [work.transaction_hash]), readBlock('0x' + work.block_number.toString(16)),
        readBlock('finalized'), readBlock('latest')
    ]);
    const registered = receipt?.logs?.find(log => Number(log.logIndex) === work.registration_log_index);
    const event = registered && address(registered.address) === scope.expectedCoreAddress && core.interface.parseLog(registered);
    if (Number(receipt?.status) !== 1 || address(receipt.transactionHash) !== address(work.transaction_hash) ||
        Number(receipt.blockNumber) !== work.block_number || !hash(canonical?.hash) || canonical.hash !== receipt.blockHash ||
        !finalized || Number(finalized.number) < work.block_number || event?.name !== 'ArtworkRegistered' ||
        String(event.args.artworkId) !== work.artwork_id || address(event.args.creator) !== address(work.creator)) {
        throw new Error('The finalized registration could not be verified.');
    }
    const age = Date.now() / 1000 - Number(head?.timestamp);
    if (!head || !Number.isFinite(age) || age < -60 || age > 120 || Number(head.number) < Number(finalized.number)) {
        throw new Error('The wallet returned an outdated block. Check again.');
    }
    const block = {blockTag: Number(head.number)};
    const [live, token, paused] = await Promise.all([
        core.works(work.artwork_id, block), nft.artworkToToken(work.artwork_id, block), core.paused(block)
    ]);
    if (address(live.creator) !== address(event.args.creator) || live.metadataURI !== event.args.metadataURI) {
        throw new Error('The current work does not match its registration.');
    }
    if (token !== 0n || live.floor !== 0n) throw new Error('This work has already been minted.');
    if (live.activeAuction === 0n) {
        if (paused) throw new Error('New auctions are paused.');
        if (address(live.creator) !== address(scope.expectedWallet)) throw new Error('Only the creator can open an auction for this work.');
        return {action: 'open'};
    }
    const [auction, due] = await Promise.all([core.auctions(live.activeAuction, block), core.dueAuctionAction(live.activeAuction, block)]);
    if (String(auction.artworkId) !== work.artwork_id) throw new Error('The active auction belongs to a different work.');
    const summary = {auctionId: String(live.activeAuction), end: Number(auction.end),
        highest: String(auction.price), highestBidder: address(auction.highestBidder)};
    if (auction.state === 1n && due === 1n) return {action: 'close', ...summary};
    if (auction.state === 2n && due === 0n && Number(head.timestamp) <= Number(auction.deadline)) {
        if (summary.highestBidder !== scope.expectedWallet) throw new Error('Only the winning wallet can pay and mint this NFT.');
        const remaining = auction.price > auction.deposit ? auction.price - auction.deposit : 0n;
        return {action: 'settle', ...summary, deadline: Number(auction.deadline), paymentWei: String(remaining),
            payment: contracts.formatEth(remaining), locked: contracts.formatEth(auction.deposit)};
    }
    if (auction.state !== 1n || due !== 0n || Number(head.timestamp) >= Number(auction.end)) {
        throw new Error('This auction is no longer accepting bids.');
    }
    if (paused) throw new Error('New bids are paused.');
    if ([live.creator, auction.highestBidder].some(wallet => address(wallet) === address(scope.expectedWallet))) {
        throw new Error('The creator and the current highest bidder cannot bid.');
    }
    const minimum = await core.minimumBid(live.activeAuction, block);
    if (minimum <= 0n) throw new Error('The current minimum bid is unavailable.');
    return {action: 'bid', ...summary, minimum: contracts.formatEth(minimum)};
}

export async function inspectRegisteredAuction({contracts, provider, work, wallet, routeId, routeIssuer}) {
    if (!isSelectedRegistration(contracts, work, routeId, routeIssuer)) throw new Error('Open the registration on its active issuing contracts.');
    const account = await readAuctionCreationWallet(provider);
    if (address(wallet) !== account.walletAddress) throw new Error('Your connected wallet changed.');
    await contracts.init(provider, {passiveWallet: wallet});
    const scope = {expectedArtworkId: work.artwork_id, expectedChainId: account.chainId, expectedWallet: account.walletAddress,
        expectedCoreAddress: address(work.core_address), expectedNftAddress: address(work.nft_address)};
    const state = await freshAuction(contracts, work, scope);
    await contracts.assertExpectedWallet(scope);
    return {scope, state};
}

export async function reviewRegisteredTerms(contracts, quote, price, hours) {
    if (quote.state.action === 'close') return {deposit: '0'};
    if (quote.state.action === 'settle') return {deposit: quote.state.payment};
    const amount = parseUserEthAmount(price);
    if (quote.state.action === 'open') {
        if (![24, 36, 48].includes(hours)) throw new Error('Choose a supported auction duration.');
        return {price: amount.eth, hours, deposit: '0'};
    }
    if (amount.wei < parseUserEthAmount(quote.state.minimum).wei) throw new Error('Enter at least the current minimum bid.');
    contracts.checkWalletIssuer(quote.scope, contracts.coreContract, true);
    const deposit = await contracts.getRequiredBidDeposit(amount.eth);
    return {price: amount.eth, deposit: contracts.formatEth(deposit)};
}

export async function submitRegisteredAuction({contracts, work, wallet, routeId, routeIssuer}, quote, terms, isCurrent, onSubmitted) {
    const {scope, state} = quote;
    const assertCurrent = () => {
        if (!isCurrent() || scope.expectedWallet !== address(wallet) || scope.expectedArtworkId !== work.artwork_id ||
            !isSelectedRegistration(contracts, work, routeId, routeIssuer)) throw new Error('Open the current registration and review again.');
    };
    assertCurrent();
    const options = {...scope, assertCurrent, onSubmitted, beforeSubmit: async () => {
        assertCurrent();
        const fresh = await freshAuction(contracts, work, scope);
        const reviewed = await reviewRegisteredTerms(contracts, quote, terms.price, terms.hours);
        if (JSON.stringify(fresh) !== JSON.stringify(state) || reviewed.deposit !== terms.deposit) {
            throw new Error('The auction terms changed. Check the auction again.');
        }
    }};
    switch (state.action) {
        case 'open': return contracts.createAuction(work.artwork_id, terms.price, terms.hours, options);
        case 'bid': return contracts.placeBid(state.auctionId, terms.price, options);
        case 'close': return contracts.endAuction(state.auctionId, options);
        case 'settle': return contracts.completeSettlement(state.auctionId, {...options, expectedPaymentWei: state.paymentWei});
        default: throw new Error('The auction action is unavailable.');
    }
}
