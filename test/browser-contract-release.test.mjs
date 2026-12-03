import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildBrowserContractRelease } from '../scripts/browser-contract-release.mjs';
import { rehearsalCore, rehearsalNft } from '../scripts/rehearsal-review/deployment.mjs';

const original = await readFile(new URL('../contracts-config.js', import.meta.url), 'utf8');
const env = { ARTSOUL_BROWSER_ISSUER: 'ordinary', ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: rehearsalCore,
    ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA: rehearsalNft };
function readConfig(source) {
    const window = {};
    runInNewContext(source, { window });
    return JSON.parse(JSON.stringify(window.ARTSOUL_CONTRACTS));
}

test('default build preserves the prototype byte for byte', () => {
    assert.equal(buildBrowserContractRelease(original, {}), original);
});

test('ordinary release pins the server pair and preserves the historical network', () => {
    const config = readConfig(buildBrowserContractRelease(original, env));
    assert.deepEqual(config.baseSepolia, { chainId: 84532, core: rehearsalCore, nft: rehearsalNft,
        projectNFT: '0x0000000000000000000000000000000000000000' });
    assert.deepEqual(config.sepolia, readConfig(original).sepolia);
});

test('a partial pair, a different issuer or an unknown release stops the build', () => {
    for (const change of [{ ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: undefined }, { ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA: undefined },
        { ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA: rehearsalNft }, { ARTSOUL_BROWSER_ISSUER: 'mainnet' }]) {
        assert.throws(() => buildBrowserContractRelease(original, { ...env, ...change }));
    }
});
