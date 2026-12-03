import { pathToFileURL } from 'node:url';
import { readOrdinaryRegistration, readOrdinaryRegistrationRange } from '../src/indexer/nft-deployment-proof.js';
import { InputError, readReviewedOrdinaryPair, verifyPairReading } from './read-reviewed-ordinary-pair.mjs';
import { sequencedRead } from './serve-rehearsal-review.mjs';
import { requireIndependentProviders } from './verify-treasury-safes.mjs';

export async function discoverOrdinaryRegistrations(pair, fromBlock, blockNumber, providers, previousBlockHash, countOnly = false) {
    if (pair.chainId !== 84532 || !Number.isSafeInteger(fromBlock) || fromBlock < 1 ||
        !Number.isSafeInteger(blockNumber) || blockNumber < fromBlock || blockNumber - fromBlock >= (countOnly ? 1000000 : 1000) ||
        (previousBlockHash !== undefined && !/^0x[0-9a-f]{64}$/.test(previousBlockHash))) {
        throw new InputError('Choose a range of 1 to 1000 Base Sepolia blocks and an optional predecessor hash.');
    }
    requireIndependentProviders(providers);
    const tag = '0x' + blockNumber.toString(16);
    const header = await providers[0]('eth_getBlockByNumber', [tag, false]);
    if (header?.number !== tag) throw new Error('Registration range endpoint is unavailable.');
    const range = { fromBlock, blockNumber, blockHash: header.hash, previousBlockHash, countOnly };
    const { locations, ...coverage } = await verifyPairReading(pair, range, providers, readOrdinaryRegistrationRange);
    const registrations = [];
    for (const location of locations) {
        const registration = await verifyPairReading(pair, location, providers, readOrdinaryRegistration);
        if (registration.artworkId !== location.artworkId) throw new Error('Registration receipt differs from the discovered log.');
        registrations.push(registration);
    }
    return { ...coverage, registrations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const [file, from, to, previous, ...extra] = process.argv.slice(2);
        if (!file || ![from,to].every(value => /^[1-9]\d*$/.test(value)) || extra.length) {
            throw new InputError('Usage: node scripts/read-ordinary-registration-range.mjs PAIR FROM_BLOCK TO_BLOCK [PREDECESSOR_HASH]');
        }
        const pair = await readReviewedOrdinaryPair(file);
        const urls = [process.env.ARTSOUL_ORDINARY_RPC_URL, process.env.ARTSOUL_ORDINARY_RPC_CHECK_URL];
        if (!urls.every(Boolean)) throw new InputError('Set both independent ordinary RPC endpoints.');
        console.log(JSON.stringify(await discoverOrdinaryRegistrations(pair, Number(from), Number(to), urls.map(sequencedRead), previous)));
    } catch (error) {
        console.error(error instanceof InputError ? error.message : 'Could not verify the finalized registration range. Check the range, pair and both RPC providers.');
        process.exitCode = 1;
    }
}
