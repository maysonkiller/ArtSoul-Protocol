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
    if (release === 'ordinary' && (env.ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== rehearsalCore.toLowerCase() ||
            env.ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA?.toLowerCase() !== rehearsalNft.toLowerCase())) {
        throw new Error('The publication API and browser build must select the same reviewed Base Sepolia contracts.');
    }
    return browserContractRelease(original, release);
}
