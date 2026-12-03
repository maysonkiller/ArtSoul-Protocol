import { AbiCoder, ZeroAddress, ZeroHash, concat, getAddress, keccak256 } from 'ethers';

const hash = /^0x[0-9a-f]{64}$/i;
const max = 0xffffffff;
const coder = AbiCoder.defaultAbiCoder();
const combine = (a, b) => keccak256(concat(a < b ? [a, b] : [b, a]));
const leaf = (collection, account, allowance) => keccak256(keccak256(coder.encode(
    ['uint256', 'address', 'uint256', 'address', 'uint256'], [84532, collection, 0, account, allowance]
)));

export function parseAllowlistMembers(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 70000) throw new Error('Enter up to 1,000 wallets with a mint allowance for each.');
    const lines = text.trim().split(/\r?\n/);
    if (lines.length > 1000) throw new Error('This builder supports up to 1,000 wallets per list.');
    const seen = new Set();
    return lines.map((row, i) => {
        const parts = row.trim().split(/[\s,]+/);
        let account;
        try { account = getAddress(parts[0]); } catch { /* Report the row below. */ }
        const allowance = Number(parts[1]);
        if (!account || account === ZeroAddress || parts.length !== 2 || !/^[1-9]\d*$/.test(parts[1]) || allowance > max) {
            throw new Error('Row ' + (i + 1) + ' needs a wallet address and a positive whole allowance up to 4,294,967,295.');
        }
        if (seen.has(account)) throw new Error('Duplicate wallet on row ' + (i + 1) + '. Give each wallet a single allowance.');
        seen.add(account);
        return { account, allowance };
    }).sort((a, b) => a.account.toLowerCase().localeCompare(b.account.toLowerCase(), 'en'));
}

export function createAllowlistManifest(collection, text) {
    collection = getAddress(collection);
    if (collection === ZeroAddress) throw new Error('Verify the deployed collection before generating its allowlist.');
    const members = parseAllowlistMembers(text);
    const levels = [members.map(member => leaf(collection, member.account, member.allowance))];
    while (levels.at(-1).length > 1) {
        const current = levels.at(-1), next = [];
        for (let i = 0; i < current.length; i += 2) next.push(i + 1 < current.length ? combine(current[i], current[i + 1]) : current[i]);
        levels.push(next);
    }
    const root = levels.at(-1)[0];
    return { version: 1, chainId: 84532, collection, phaseId: 0, root, members: members.map((member, index) => {
        const proof = [];
        for (const level of levels.slice(0, -1)) {
            const sibling = index ^ 1;
            if (sibling < level.length) proof.push(level[sibling]);
            index = Math.floor(index / 2);
        }
        return { ...member, proof };
    }) };
}

export function individualAllowlistProof(manifest, account) {
    const { members, ...scope } = manifest;
    const address = getAddress(account);
    const member = members.find(row => row.account === address);
    if (!member) throw new Error('This wallet is not on the saved allowlist.');
    return { ...scope, ...member };
}

export function readAllowlistManifest(raw) {
    if (typeof raw !== 'string' || raw.length > 3000000) throw new Error('Choose a private allowlist manifest smaller than 3 MB.');
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || saved.chainId !== 84532 || saved.phaseId !== 0 || !Array.isArray(saved.members) ||
        !saved.members.length || saved.members.length > 1000) throw new Error('Choose a private Base Sepolia allowlist manifest.');
    for (const row of saved.members) {
        if (!row || typeof row.account !== 'string' || !Number.isSafeInteger(row.allowance)) throw new Error('The saved wallet list is invalid.');
        verifyAllowlistProof({ ...saved, ...row }, { collection: saved.collection, account: row.account, phaseId: 0, root: saved.root });
    }
    const memberText = saved.members.map(row => getAddress(row.account) + ', ' + row.allowance).join('\n');
    const restored = createAllowlistManifest(saved.collection, memberText);
    if (restored.root !== saved.root) throw new Error('This manifest does not contain the complete original wallet list.');
    return { memberText, collection: restored.collection, root: restored.root };
}

export function verifyAllowlistProof(record, { collection, account, root, phaseId }) {
    if (!record || record.version !== 1 || record.chainId !== 84532 || record.phaseId !== 0 || phaseId !== 0 ||
        getAddress(record.collection) !== getAddress(collection) || getAddress(record.account) !== getAddress(account) ||
        !hash.test(root) || root === ZeroHash || record.root !== root || !Number.isSafeInteger(record.allowance) ||
        record.allowance < 1 || record.allowance > max || !Array.isArray(record.proof) || record.proof.length > 64 ||
        record.proof.some(value => typeof value !== 'string' || !hash.test(value))) throw new Error('The proof belongs to different collection terms or a different wallet.');
    const derived = record.proof.reduce((node, sibling) => combine(node, sibling.toLowerCase()), leaf(collection, account, record.allowance));
    if (derived !== root) throw new Error('The wallet and allowance do not match the locked allowlist root.');
    return { allowance: BigInt(record.allowance), proof: record.proof };
}
