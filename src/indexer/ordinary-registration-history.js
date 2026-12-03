import { appendExact } from './finalized-evidence.js';
import { appendOrdinaryRegistration, withOrdinaryIssuer } from './ordinary-settlement-intake.js';

export async function ordinaryRegistrationProgress(db, pair, origin) {
    const { rows: [tip] } = await db.query(`WITH recent AS (
        SELECT * FROM artsoul_private.ordinary_registration_ranges WHERE chain_id=$1 AND core_address=$2
        ORDER BY through_block DESC LIMIT 2
    ), tip AS (SELECT * FROM recent ORDER BY through_block DESC LIMIT 1)
    SELECT tip.*, i.nft_address, i.core_code_hash, i.nft_code_hash,
        tip.from_block=tip.origin_block OR EXISTS (
            SELECT 1 FROM recent p WHERE p.through_block=tip.from_block-1 AND p.through_hash=tip.previous_hash
                AND p.work_count_after=tip.work_count_before AND p.origin_block=tip.origin_block
                AND p.origin_previous_hash=tip.origin_previous_hash
        ) AS linked, NOT EXISTS (
            SELECT 1 FROM recent r WHERE r.work_count_after-r.work_count_before <> (
                SELECT count(*) FROM artsoul_private.ordinary_registrations w
                WHERE w.chain_id=r.chain_id AND w.core_address=r.core_address
                    AND w.artwork_id>r.work_count_before AND w.artwork_id<=r.work_count_after
                    AND w.block_number BETWEEN r.from_block AND r.through_block
            )
        ) AS complete
    FROM tip JOIN artsoul_private.ordinary_issuers i USING (chain_id,core_address)`,
        [pair.chainId, pair.coreAddress.toLowerCase()]);
    if (!tip) return { fromBlock: origin.fromBlock, previousBlockHash: origin.previousBlockHash, workCount: '0' };
    if (Number(tip.origin_block) !== origin.fromBlock || tip.origin_previous_hash !== origin.previousBlockHash ||
        tip.nft_address !== pair.nftAddress.toLowerCase() || tip.core_code_hash !== pair.expectedCoreCodeHash.toLowerCase() ||
        tip.nft_code_hash !== pair.expectedNftCodeHash.toLowerCase() || !tip.linked || !tip.complete) {
        throw new Error('Registration checkpoint, issuer or retained registrations differ from the reviewed history.');
    }
    return { fromBlock: Number(tip.through_block) + 1, previousBlockHash: tip.through_hash, workCount: tip.work_count_after };
}

export function commitOrdinaryRegistrationRange(pool, pair, origin, batch) {
    const source = { chainId: pair.chainId, contractAddress: pair.coreAddress, nftAddress: pair.nftAddress };
    if (batch.rpcReadings !== 2 || batch.chainId !== 84532 || batch.coreCodeHash !== pair.expectedCoreCodeHash.toLowerCase() ||
        batch.nftCodeHash !== pair.expectedNftCodeHash.toLowerCase() || batch.registrations.length > 100 ||
        BigInt(batch.workCountAfter) - BigInt(batch.workCountBefore) !== BigInt(batch.registrations.length)) {
        throw new Error('Registration range differs from the reviewed pair or work count.');
    }
    const coverage = { chain_id: pair.chainId, core_address: batch.coreAddress, origin_block: origin.fromBlock,
        origin_previous_hash: origin.previousBlockHash, from_block: batch.fromBlock, previous_hash: batch.previousBlockHash,
        through_block: batch.blockNumber, through_hash: batch.blockHash,
        work_count_before: batch.workCountBefore, work_count_after: batch.workCountAfter };
    return withOrdinaryIssuer(pool, source, { isCurrent: () => true }, batch, async client => {
        const scope = [pair.chainId, batch.coreAddress];
        await client.query('SELECT 1 FROM artsoul_private.ordinary_issuers WHERE chain_id=$1 AND core_address=$2 FOR UPDATE', scope);
        const next = await ordinaryRegistrationProgress(client, pair, origin);
        if (next.fromBlock !== batch.fromBlock || next.previousBlockHash !== batch.previousBlockHash ||
            next.workCount !== batch.workCountBefore) {
            // An identical committed interval can be retried after a lost acknowledgement.
            const existing = await client.query(`SELECT 1 FROM artsoul_private.ordinary_registration_ranges
                WHERE chain_id=$1 AND core_address=$2 AND from_block=$3 AND through_block=$4`,
                [...scope, batch.fromBlock, batch.blockNumber]);
            if (!existing.rowCount) throw new Error('Ordinary registration history checkpoint changed');
        }
        const inserted = await appendExact(client, 'ordinary_registration_ranges', coverage);
        for (const [i, work] of batch.registrations.entries()) {
            if (work.rpcReadings !== 2 || work.chainId !== batch.chainId || work.coreAddress !== batch.coreAddress ||
                work.nftAddress !== batch.nftAddress || work.coreCodeHash !== batch.coreCodeHash || work.nftCodeHash !== batch.nftCodeHash ||
                work.blockNumber < batch.fromBlock || work.blockNumber > batch.blockNumber ||
                (work.blockNumber === batch.blockNumber && work.blockHash !== batch.blockHash) ||
                BigInt(work.artworkId) !== BigInt(batch.workCountBefore) + BigInt(i + 1)) {
                throw new Error('Registration differs from its verified range.');
            }
            await appendOrdinaryRegistration(client, work);
        }
        return inserted;
    });
}
