import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkGenesisMetadata } from '../scripts/check-genesis-metadata.mjs';
import { prepareGenesisMediaManifest } from '../scripts/prepare-genesis-media-manifest.mjs';
import { MAX_ARTWORK_UPLOAD_BYTES, MAX_METADATA_BYTES } from '../src/config/upload-policy.js';

const sample = fileURLToPath(new URL('./fixtures/genesis-media-sample-only/', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/prepare-genesis-media-manifest.mjs', import.meta.url));
const sampleHash = '05f51c9f585ec5407af5734d443c6cbc585f3f341bcf954c4207ce5cfafd4068';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'genesis-sample-only-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = join(root, 'review copy');
    await cp(sample, folder, { recursive: true });
    const selection = join(folder, 'selection.json');
    const plan = JSON.parse(await readFile(selection));
    const save = value => writeFile(selection, JSON.stringify(value));
    return { folder, selection, plan, save };
}

test('preparation preserves exact author bytes and produces the same manifest after reordering and relocation', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const first = run('prepare', join(sample, 'selection.json'));
    assert.equal(first.status, 0, first.stderr);
    assert.equal(sha(first.stdout), sampleHash);
    plan.tokens.reverse();
    await save(plan);
    const second = run('prepare', selection);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout, first.stdout);
    const manifest = JSON.parse(second.stdout);
    assert.equal(manifest.purpose, 'sample-only');
    assert.equal(manifest.chainId, 8453);
    assert.deepEqual(manifest.tokens.map(t => [t.tokenId, t.category]), [[0, 'Founder'], [201, 'Community']]);
    for (const token of manifest.tokens) {
        assert.equal(token.resources.metadata.uri, plan.metadataPrefix + token.tokenId);
        const metadataBytes = await readFile(join(folder, 'metadata', String(token.tokenId)));
        const metadata = JSON.parse(metadataBytes);
        assert.equal(token.name, metadata.name);
        for (const [field, bytes, uri] of [
            ['metadata', metadataBytes, plan.metadataPrefix + token.tokenId],
            ['image', await readFile(join(folder, 'sample-only.png')), metadata.image],
            ['animation_url', await readFile(join(folder, 'sample-only.gif')), metadata.animation_url]
        ]) assert.deepEqual(token.resources[field], { uri, bytes: bytes.length, sha256: sha(bytes) });
    }
    const review = run('review', selection, sampleHash.toUpperCase());
    assert.equal(review.status, 0, review.stderr);
    assert.deepEqual(JSON.parse(review.stdout), { purpose: 'sample-only', serials: 2, manifestSha256: sampleHash });
});

test('review binds the list, purpose, category and exact metadata and media bytes', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const reclassified = plan.tokens.map(t => t.tokenId === 201 ? { ...t, category: 'MainnetActivity' } : t);
    for (const changed of [{ ...plan, tokens: plan.tokens.slice(0, 1) }, { ...plan, purpose: 'candidate' },
        { ...plan, tokens: reclassified }]) {
        await save(changed);
        const result = run('review', selection, sampleHash);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /retained manifest/);
    }
    await save(plan);
    const path = join(folder, 'metadata', '201');
    const original = await readFile(path);
    const bytes = Buffer.from(original);
    bytes[bytes.indexOf(10)] = 32; // Same parsed fields and file length.
    await writeFile(path, bytes);
    assert.equal(run('review', selection, sampleHash).status, 1);
    await writeFile(path, original);
    const motion = join(folder, 'sample-only.gif');
    const gif = await readFile(motion);
    gif[13] ^= 1;
    await writeFile(motion, gif);
    const changedMedia = run('review', selection, sampleHash);
    assert.equal(changedMedia.status, 1);
    assert.match(changedMedia.stderr, /retained manifest/);
    assert.equal(run('review', selection).status, 1);
    assert.equal(run('prepare', selection, sampleHash).status, 1);
});

test('individually consistent serials cannot assign different bytes to the same IPFS file across the selection', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
    const changed = await readFile(join(folder, 'sample-only.gif'));
    changed[13] ^= 1; // A different palette, with the same length.
    await writeFile(join(folder, 'other.gif'), changed);
    plan.tokens.find(t => t.tokenId === 201).animationFile = 'other.gif';
    await save(plan);
    const individual = [];
    for (const token of plan.tokens) {
        individual.push(await checkGenesisMetadata(plan.metadataPrefix, String(token.tokenId), {
            metadata: join(folder, 'metadata', String(token.tokenId)), image: join(folder, token.imageFile),
            animation_url: join(folder, token.animationFile)
        }));
    }
    const [a, b] = individual.map(r => r.resources.animation_url);
    assert.equal(a.uri, b.uri);
    assert.notEqual(a.sha256, b.sha256);
    await assert.rejects(prepareGenesisMediaManifest(selection), /Different local files claim the same IPFS resource/);
    const file = join(folder, 'metadata', '201');
    const metadata = JSON.parse(await readFile(file));
    // CIDv0 and an escaped filename refer to the same sample DAG-PB directory and entry.
    metadata.animation_url = 'ipfs://Qmf5S3yrUbuTLqBGu1XNkFVLzdxJxLgtgiLVh6D2yH6b8x/%73ample-only.gif';
    await writeFile(file, JSON.stringify(metadata));
    await assert.rejects(prepareGenesisMediaManifest(selection), /same IPFS resource/);
    await writeFile(join(folder, 'other.gif'), await readFile(join(folder, 'sample-only.gif')));
    const reviewed = await prepareGenesisMediaManifest(selection);
    assert.equal(reviewed.tokens[1].resources.animation_url.uri, metadata.animation_url);
    assert.equal(fetch.mock.callCount(), 0);
});

test('serial bounds follow the founder and team reserves and leave both public categories available', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const token = plan.tokens[0];
    const metadata = JSON.parse(await readFile(join(folder, 'metadata', '201')));
    const slots = [[0, 'Founder'], [1, 'Team'], [2, 'Team'], [10, 'Team'], [200, 'Team'], [201, 'Community'], [9999, 'MainnetActivity']];
    for (const [tokenId] of slots) {
        await writeFile(join(folder, 'metadata', String(tokenId)), JSON.stringify({ ...metadata, name: 'Sample only #' + tokenId }));
    }
    plan.tokens = slots.map(([tokenId, category]) => ({ ...token, tokenId, category })).reverse();
    await save(plan);
    assert.deepEqual((await prepareGenesisMediaManifest(selection)).tokens.map(t => [t.tokenId, t.category]), slots);
    for (const [tokenId, category] of [[0, 'Team'], [1, 'Founder'], [200, 'MainnetActivity'], [201, 'Team'],
        [9999, 'Other'], [10000, 'Community'], [-1, 'Founder'], ['0201', 'Community'], [1.5, 'Team']]) {
        await save({ ...plan, tokens: [{ ...token, tokenId, category }] });
        await assert.rejects(prepareGenesisMediaManifest(selection), /category|integer Genesis serials/);
    }
    for (const tokens of [[], [token, token], [{ ...token, recipient: 'sample-only' }]]) {
        await save({ ...plan, tokens });
        await assert.rejects(prepareGenesisMediaManifest(selection));
    }
});

test('rejects malformed token metadata, mutable references, invalid CIDs and raw content substitutions', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const file = join(folder, 'metadata', '0');
    const metadata = JSON.parse(await readFile(file));
    for (const bytes of [Buffer.from([255]), '{', '[]', JSON.stringify({ ...metadata, name: ' ' }),
        JSON.stringify({ ...metadata, image: null }), JSON.stringify({ ...metadata, animation_url: undefined })]) {
        await writeFile(file, bytes);
        await assert.rejects(prepareGenesisMediaManifest(selection), /Genesis serial 0/);
    }
    for (const uri of ['https://example.invalid/a.gif', 'ipns://sample', 'ipfs://b' + 'a'.repeat(58),
        metadata.animation_url + '?rev=2', metadata.animation_url + '#frame', plan.metadataPrefix + '%2e%2e/sample.gif',
        plan.metadataPrefix + 'a%2fb.gif', metadata.image + '/sample.gif', metadata.image]) {
        await writeFile(file, JSON.stringify({ ...metadata, animation_url: uri }));
        await assert.rejects(prepareGenesisMediaManifest(selection), /IPFS/);
    }
    await writeFile(file, JSON.stringify(metadata));
    await writeFile(join(folder, 'sample-only.png'), Buffer.alloc(67));
    await assert.rejects(prepareGenesisMediaManifest(selection), /Raw IPFS CID differs/);
    for (const prefix of [undefined, 'ipfs://placeholder/', plan.metadataPrefix + 'nested/', plan.metadataPrefix.slice(0, -1),
        plan.metadataPrefix.slice(0, -2) + 'z/']) {
        await save({ ...plan, metadataPrefix: prefix });
        await assert.rejects(prepareGenesisMediaManifest(selection), /directory root/);
    }
});

test('incomplete folders, redirected files and oversized inputs fail without partial manifest output', async t => {
    const { folder, selection, plan, save } = await fixture(t);
    const token = plan.tokens[0];
    for (const change of [{ imageFile: '../other' }, { animationFile: '/outside' }, { animationFile: 'metadata' },
        { imageFile: 'missing' }, { animationFile: 'missing' }, { tokenId: 300 }]) {
        await save({ ...plan, tokens: [plan.tokens[1], { ...token, ...change }] });
        const result = run('prepare', selection);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /Genesis serial/);
    }
    const elsewhere = join(dirname(folder), 'other');
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, 'sample.gif'), 'outside');
    await symlink(elsewhere, join(folder, 'redirected'), 'junction');
    await save({ ...plan, tokens: [{ ...token, animationFile: 'redirected/sample.gif' }] });
    await assert.rejects(prepareGenesisMediaManifest(selection), /inside the selection folder/);
    await save(plan);
    const image = join(folder, 'sample-only.png');
    await truncate(image, MAX_ARTWORK_UPLOAD_BYTES + 1);
    await assert.rejects(prepareGenesisMediaManifest(selection), /invalid size/);
    const meta = join(folder, 'metadata', '0');
    await truncate(meta, MAX_METADATA_BYTES + 1);
    await assert.rejects(prepareGenesisMediaManifest(selection), /invalid size/);
});
