// Assemble exact local media bytes for review. All output goes to stdout after the last check.
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkGenesisMetadata, isGenesisMetadataPrefix, sha256 } from './check-genesis-metadata.mjs';
import { readReviewedFile } from './security/read-reviewed-file.mjs';

function hasFields(object, fields) {
    return object && typeof object === 'object' && !Array.isArray(object) &&
        Object.keys(object).length === fields.length && fields.every(field => Object.hasOwn(object, field));
}

function selectedTokens(plan) {
    if (!hasFields(plan, ['purpose', 'metadataPrefix', 'tokens']) ||
        !['sample-only', 'candidate'].includes(plan.purpose) || !isGenesisMetadataPrefix(plan.metadataPrefix) ||
        !Array.isArray(plan.tokens) || !plan.tokens.length || plan.tokens.length > 10000) {
        throw new Error('Supply a sample-only or candidate selection, a Genesis IPFS directory root and the selected tokens.');
    }
    const seen = new Set();
    for (const token of plan.tokens) {
        if (!hasFields(token, ['tokenId', 'category', 'imageFile', 'animationFile'])) {
            throw new Error('Each selection needs a tokenId, category, imageFile and animationFile.');
        }
        const { tokenId, category } = token;
        if (!Number.isInteger(tokenId) || tokenId < 0 || tokenId > 9999 || seen.has(tokenId)) {
            throw new Error('Supply unique integer Genesis serials from 0 through 9999.');
        }
        seen.add(tokenId);
        // ArtSoulGenesis.grantBatch reserves 0 and 1–200. Either public category can use 201–9999.
        const categories = tokenId === 0 ? ['Founder'] : tokenId <= 200 ? ['Team'] : ['MainnetActivity', 'Community'];
        if (!categories.includes(category)) throw new Error(`Invalid category for Genesis serial ${tokenId}.`);
    }
    return [...plan.tokens].sort((a, b) => a.tokenId - b.tokenId);
}

async function localFile(folder, relative) {
    if (typeof relative !== 'string' || /[\\:\x00-\x1f]/.test(relative) ||
        relative.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('Use relative file paths inside the selection folder.');
    }
    const file = join(folder, relative);
    if (await realpath(file) !== file || !(await lstat(file)).isFile()) {
        throw new Error('Each input must be a regular local file inside the selection folder.');
    }
    return file;
}

const base32 = 'abcdefghijklmnopqrstuvwxyz234567';
function sha256Cid(codec, digest) {
    // CIDv1, single-byte codec, SHA2-256 multihash; unpadded lower-case base32.
    const bytes = Buffer.from([1, codec, 0x12, 32, ...Buffer.from(digest, 'hex')]);
    let result = 'b', bits = 0, value = 0;
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            result += base32[(value >>> bits) & 31];
        }
    }
    return result + base32[(value << (5 - bits)) & 31];
}

function resourceKey({ uri, sha256: digest }) {
    let [cid, ...path] = uri.slice('ipfs://'.length).split('/');
    if (path.includes('')) throw new Error('IPFS media paths must identify a file.');
    if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) {
        // A CIDv0 and its CIDv1 DAG-PB spelling refer to the same object.
        const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
        let value = 0n;
        for (const digit of cid) value = value * 58n + BigInt(alphabet.indexOf(digit));
        const multihash = value.toString(16);
        if (!/^1220[a-f0-9]{64}$/.test(multihash)) throw new Error('Invalid IPFS CIDv0 multihash.');
        cid = sha256Cid(0x70, multihash.slice(4));
    }
    if (cid.startsWith('bafkrei')) {
        if (path.length || cid !== sha256Cid(0x55, digest)) throw new Error('Raw IPFS CID differs from the local file.');
    } else if (!isGenesisMetadataPrefix('ipfs://' + cid + '/')) {
        throw new Error('Use a SHA2-256 IPFS CID for a DAG-PB object or a raw file.');
    }
    return [cid, ...path.map(decodeURIComponent)].join('/');
}

export async function prepareGenesisMediaManifest(selectionFile) {
    if (!selectionFile || /^[/\\]{2}/.test(selectionFile)) throw new Error('Supply a local selection file.');
    const selection = resolve(selectionFile);
    if (/^[/\\]{2}/.test(selection)) throw new Error('Supply a local selection file.');
    const folder = await realpath(dirname(selection));
    const bytes = await readReviewedFile(await localFile(folder, basename(selection)), 4 * 1024 * 1024);
    const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const tokens = [], digests = new Map();
    for (const { tokenId, category, imageFile, animationFile } of selectedTokens(plan)) {
        try {
            const { name, resources } = await checkGenesisMetadata(plan.metadataPrefix, String(tokenId), {
                metadata: await localFile(folder, 'metadata/' + tokenId),
                image: await localFile(folder, imageFile),
                animation_url: await localFile(folder, animationFile)
            });
            for (const resource of Object.values(resources)) {
                const key = resourceKey(resource);
                if (digests.has(key) && digests.get(key) !== resource.sha256) {
                    throw new Error('Different local files claim the same IPFS resource.');
                }
                digests.set(key, resource.sha256);
            }
            tokens.push({ tokenId, category, name, resources });
        } catch (error) {
            throw new Error(`Genesis serial ${tokenId}: ${error.message}`);
        }
    }
    return { format: 'artsoul-genesis-media-v1', purpose: plan.purpose, chainId: 8453, metadataPrefix: plan.metadataPrefix, tokens };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [mode, selection, expected, ...extra] = process.argv.slice(2);
        if (!selection || extra.length || !(mode === 'prepare' && expected === undefined ||
            mode === 'review' && expected?.length === 64 && /^[a-f0-9]+$/i.test(expected))) {
            throw new Error('Usage: prepare-genesis-media-manifest.mjs prepare <selection.json> | review <selection.json> <manifest-sha256>');
        }
        const manifest = await prepareGenesisMediaManifest(selection);
        const output = JSON.stringify(manifest, null, 2) + '\n';
        if (mode === 'prepare') process.stdout.write(output);
        else {
            const manifestSha256 = sha256(output);
            if (manifestSha256 !== expected.toLowerCase()) throw new Error('Local selection differs from the independently retained manifest SHA-256.');
            console.log(JSON.stringify({ purpose: manifest.purpose, serials: manifest.tokens.length, manifestSha256 }));
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
