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

test('the hosted guest candidate requires an isolated origin and the ordinary index', () => {
    const ref = 'a'.repeat(20);
    const origin = 'https://' + ref + '.supabase.co';
    const branch = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'local/artist-candidate' };
    const guest = { ...env, ...branch, ARTSOUL_GUEST_SUPABASE_PROJECT_REF: ref, SUPABASE_URL: origin,
        NEXT_PUBLIC_SUPABASE_URL: origin + '/', ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true', ARTSOUL_ORDINARY_STATUS_ENABLED: 'true' };
    assert.throws(() => buildBrowserContractRelease(original, branch));
    assert.throws(() => buildBrowserContractRelease(original, { ...branch, VERCEL_GIT_COMMIT_REF: 'codex/local-guest-verification' }));
    for (const change of [{ ARTSOUL_BROWSER_ISSUER: 'prototype' }, { ARTSOUL_ORDINARY_RECEIPTS_ENABLED: undefined },
        { ARTSOUL_ORDINARY_STATUS_ENABLED: 'false' }, { ARTSOUL_GUEST_SUPABASE_PROJECT_REF: undefined },
        { SUPABASE_URL: 'https://other.example' }, { NEXT_PUBLIC_SUPABASE_URL: 'https://other.example' }]) {
        assert.throws(() => buildBrowserContractRelease(original, { ...guest, ...change }));
    }
    const shared = 'bexigvqrunomwtjsxlej';
    const sharedUrl = 'https://' + shared + '.supabase.co';
    assert.throws(() => buildBrowserContractRelease(original, { ...guest, ARTSOUL_GUEST_SUPABASE_PROJECT_REF: shared,
        SUPABASE_URL: sharedUrl, NEXT_PUBLIC_SUPABASE_URL: sharedUrl }));
    assert.equal(buildBrowserContractRelease(original, guest), buildBrowserContractRelease(original, env));
    assert.equal(buildBrowserContractRelease(original, { ...branch, VERCEL_GIT_COMMIT_REF: 'unrelated' }), original);
    assert.equal(buildBrowserContractRelease(original, { ...branch, VERCEL_ENV: 'production' }), original);
});
