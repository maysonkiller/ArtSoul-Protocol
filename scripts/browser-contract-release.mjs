import { rehearsalCore, rehearsalNft } from './rehearsal-review/deployment.mjs';

// Only reviewed public addresses can enter the static wallet configuration.
// The archived Ethereum Sepolia configuration is shared with the existing site.
export function browserContractRelease(original, release = 'prototype') {
    if (release === 'prototype') return original;
    if (release !== 'ordinary') throw new Error('Unknown Base Sepolia browser issuer.');
    const ordinary = { chainId: 84532, core: rehearsalCore, nft: rehearsalNft,
        projectNFT: '0x0000000000000000000000000000000000000000' };
    return original.trimEnd() + '\nwindow.ARTSOUL_CONTRACTS.baseSepolia = ' + JSON.stringify(ordinary) + ';\n';
}

export function buildBrowserContractRelease(original, env) {
    const release = env.ARTSOUL_BROWSER_ISSUER ?? 'prototype';
    if (env.ARTSOUL_ACTIVE_ORDINARY_CATALOG === 'true' &&
        (release !== 'ordinary' || env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED !== 'true' || env.ARTSOUL_ORDINARY_STATUS_ENABLED !== 'true')) {
        throw new Error('The active catalog requires the matching browser contracts, registration receipts and issuer status.');
    }
    const guestBranch = ['local/artist-candidate', 'codex/local-guest-verification'].includes(env.VERCEL_GIT_COMMIT_REF);
    if (env.VERCEL_ENV === 'preview' && guestBranch) {
        if (release !== 'ordinary' || env.ARTSOUL_ORDINARY_RECEIPTS_ENABLED !== 'true' ||
                env.ARTSOUL_ORDINARY_STATUS_ENABLED !== 'true') {
            throw new Error('The guest preview requires the reviewed issuer, receipt index and indexer status.');
        }
        const project = env.ARTSOUL_GUEST_SUPABASE_PROJECT_REF;
        const origin = 'https://' + project + '.supabase.co';
        // This public project ref identifies the shared ArtSoul catalog.
        if (project === 'bexigvqrunomwtjsxlej' || !/^[a-z0-9]{20}$/.test(project ?? '') || env.SUPABASE_URL?.replace(/\/$/, '') !== origin ||
                (env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, '') !== origin)) {
            throw new Error('The guest preview must use the dedicated Supabase project selected for this branch.');
        }
    }
    if (release === 'ordinary' && (env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== rehearsalCore.toLowerCase() ||
            env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== rehearsalNft.toLowerCase())) {
        throw new Error('The publication API and browser build must select the same reviewed Base Sepolia contracts.');
    }
    return browserContractRelease(original, release);
}
