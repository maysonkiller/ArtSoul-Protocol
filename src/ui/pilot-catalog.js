import { rehearsalCore, rehearsalNft } from '../../scripts/rehearsal-review/deployment.mjs';

export function reviewedPair(core, nft) {
    return typeof core === 'string' && typeof nft === 'string' && core.toLowerCase() === rehearsalCore.toLowerCase() && nft.toLowerCase() === rehearsalNft.toLowerCase();
}

export function ordinaryRelease() {
    if (typeof __ARTSOUL_ORDINARY_RELEASE__ !== 'undefined' && __ARTSOUL_ORDINARY_RELEASE__) return true;
    const config = globalThis.window?.ARTSOUL_CONTRACTS?.baseSepolia;
    return config?.chainId === 84532 && reviewedPair(config.core, config.nft);
}

export const earlierBasePair = {
    core_address: '0x43368f7e2d5f11f4b7e11928d66d3f4a5a4e4cef',
    nft_address: '0xf061f70503c37cf2196a28f4785e524d0fb32538'
};

export function earlierIssuer(row) {
    return typeof row?.core_address === 'string' && row.core_address.toLowerCase() === earlierBasePair.core_address &&
        typeof row.nft_address === 'string' && row.nft_address.toLowerCase() === earlierBasePair.nft_address;
}

// Only records that predate the first registration on the replacement Core
// can be archived from a chain-only projection without guessing their issuer.
export function earlierRecord(row) {
    if (row?.source !== 'v41_projection' || row.moderation_hidden === true ||
        row.id !== `v41:${row.chain_id}:${row.artwork_id}` || !/^0x[0-9a-f]{64}$/i.test(row.transaction_hash)) return false;
    if ('core_address' in row || 'nft_address' in row) return row.chain_id === 84532 && earlierIssuer(row);
    return row.chain_id === 11155111 || (row.chain_id === 84532 && Number.isSafeInteger(row.block_number) &&
        row.block_number > 0 && row.block_number < 63521080);
}

// Add an entry only after the artist approves this exact public display.
export const approvedShowcase = [];
export function approvedSlide(slide, approvals = approvedShowcase) {
    if (!reviewedPair(slide.artwork.core_address, slide.artwork.nft_address) ||
        slide.artwork.moderation_hidden !== false || !slide.creator || !/^0x[0-9a-f]{64}$/i.test(slide.artwork.transaction_hash)) return false;
    return approvals.some(entry => entry.href === slide.href && entry.image === slide.image &&
        entry.title === slide.title && entry.creator === slide.creator &&
        entry.registration === slide.artwork.transaction_hash);
}
