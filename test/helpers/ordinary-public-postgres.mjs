import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { syncOrdinaryHistory } from '../../scripts/sync-ordinary-history.mjs';
import { readReviewedOrdinaryPair } from '../../scripts/read-reviewed-ordinary-pair.mjs';
import { sequencedRead } from '../../scripts/serve-rehearsal-review.mjs';
import workerStatus from '../../scripts/ordinary-indexer/check.cjs';

export async function checkOrdinaryPublicReceipts(pool) {
  assert.equal(pool.options.host, '127.0.0.1');
  const record = JSON.parse(await readFile('docs/testnet/ordinary-auction-1-settlement.json', 'utf8'));
  const reg = record.registration, mint = record.mintBlockEvidence;
  const previous = '0x' + '1'.repeat(64), registrationHash = '0x' + '2'.repeat(64);
  const key = [record.chainId, record.coreAddress];
  await pool.query(await readFile('sql/migrations/phase18_artwork_moderation_visibility.sql', 'utf8'));
  await pool.query(await readFile('sql/migrations/20261202125829_ordinary_public_artwork_receipts.sql', 'utf8'));
  await pool.query(await readFile('sql/migrations/20261203000100_ordinary_worker_status.sql', 'utf8'));
  await pool.query(await readFile('sql/migrations/20261203000700_ordinary_verified_asof_checkpoint.sql', 'utf8'));
  const db = await pool.connect();
  const read = async () => {
    await db.query('SET LOCAL ROLE service_role');
    const result = await db.query('SELECT * FROM public.ordinary_artwork_receipts WHERE chain_id=$1 AND core_address=$2 AND nft_address=$3 AND artwork_id=$4',
      [...key,record.nftAddress,reg.artworkId]);
    await db.query('RESET ROLE');
    return result.rows;
  };
  try {
    await db.query('BEGIN');
    await db.query('INSERT INTO artsoul_private.ordinary_issuers VALUES ($1,$2,$3,$4,$5)', [...key,record.nftAddress,record.expectedCoreCodeHash,record.expectedNftCodeHash]);
    await db.query('INSERT INTO artsoul_private.ordinary_registrations VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [...key,reg.artworkId,reg.creator,Buffer.from('private test metadata'),reg.transactionHash,reg.blockNumber,registrationHash,reg.logIndex]);
    assert.deepEqual(await read(), []);
    await db.query('INSERT INTO artsoul_private.ordinary_registration_ranges VALUES ($1,$2,$3,$4,$3,$4,$3,$5,0,1)',
      [...key,reg.blockNumber,previous,registrationHash]);
    const [registration] = await read();
    assert.equal(registration.transaction_hash, reg.transactionHash);
    assert.equal(registration.token_id, null);
    assert.ok(!Object.hasOwn(registration,'metadata_uri'));
    await db.query('INSERT INTO artsoul_private.ordinary_settlements VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,$9,$10,$11,$12)',
      [...key,record.auctionId,reg.artworkId,mint.tokenId,'1000000000000000',reg.creator,mint.firstCollector,
        record.transactionHash,record.blockNumber,record.blockHash,record.settlementLogIndex]);
    assert.equal((await read())[0].sale_hash, null, 'a sale needs its matching mint');
    await db.query('INSERT INTO artsoul_private.ordinary_nft_ranges VALUES ($1,$2,$3,$4,$3,$4,$3,$5,0,1,1,0)',
      [...key,record.blockNumber,mint.previousBlockHash,record.blockHash]);
    await db.query(`INSERT INTO artsoul_private.ordinary_nft_transfers VALUES
      ($1,$2,$3,$3,$4,$5,$6,$7,now(),$8,'0x0000000000000000000000000000000000000000',$9)`,
      [...key,record.blockNumber,record.blockHash,record.transactionHash,mint.transactionIndex,mint.transferLogIndex,mint.tokenId,mint.firstCollector]);
    const [settled] = await read();
    assert.equal(settled.sale_hash, record.transactionHash);
    assert.equal(settled.first_collector, mint.firstCollector);
    assert.equal(settled.mint_log, mint.transferLogIndex);
    assert.ok(!Object.hasOwn(settled,'current_owner_address'));
    const health = async () => {
      await db.query('SET LOCAL ROLE service_role');
      const { rows } = await db.query('SELECT * FROM public.ordinary_worker_checkpoint');
      await db.query('RESET ROLE');
      return rows;
    };
    const now = new Date(), slower = new Date(now.getTime() - 15000);
    const observation = { observedAt: slower, throughBlock: record.blockNumber, blockHash: record.blockHash };
    await workerStatus.storeObservation(db, now, observation);
    assert.deepEqual(await health(), [], 'both real cursors must match the observation');
    await db.query('INSERT INTO artsoul_private.ordinary_registration_ranges VALUES ($1,$2,$3,$4,$5,$6,$5,$7,1,1)',
      [...key,reg.blockNumber,previous,record.blockNumber,registrationHash,record.blockHash]);
    const [healthy] = await health();
    assert.equal(healthy.through_block, String(record.blockNumber));
    assert.equal(healthy.transaction_hash, record.transactionHash);
    assert.equal(healthy.event_name, 'AuctionSettled');
    await workerStatus.storeObservation(db, slower, null);
    assert.equal((await health()).length, 1, 'a late older probe cannot supersede a newer result');
    await workerStatus.storeObservation(db, now, { ...observation, observedAt: new Date(now.getTime() - 121000) });
    assert.deepEqual(await health(), []);
    await workerStatus.storeObservation(db, now, null);
    assert.deepEqual(await health(), [], 'failed readiness revokes the prior result');
    await workerStatus.storeObservation(db, now, observation);
    await db.query('INSERT INTO artsoul_private.ordinary_registration_ranges VALUES ($1,$2,$3,$4,$5,$6,$5,$7,1,1)',
      [...key,reg.blockNumber,previous,record.blockNumber + 1,record.blockHash,registrationHash]);
    assert.equal((await health())[0].through_block, String(record.blockNumber), 'an advancing cursor preserves only the original jointly proven height');
    await workerStatus.storeObservation(db, now, { ...observation, blockHash: registrationHash });
    assert.deepEqual(await health(), [], 'the underlying ranges must agree on the hash at the observed height');
    await db.query('INSERT INTO public.artwork_moderation_visibility(chain_id,artwork_id,hidden) VALUES ($1,$2,true)', [record.chainId,reg.artworkId]);
    assert.deepEqual(await read(), []);
    await db.query('UPDATE public.artwork_moderation_visibility SET hidden=false WHERE chain_id=$1 AND artwork_id=$2', [record.chainId,reg.artworkId]);
    assert.equal((await read()).length, 1);
    for (const role of ['anon','authenticated','service_role']) {
      const { rows: [healthPriv] } = await db.query(`SELECT has_table_privilege($1,'public.ordinary_worker_checkpoint','SELECT') AS permitted,
        has_table_privilege($1,'artsoul_private.ordinary_worker_status','SELECT,INSERT,UPDATE,DELETE') AS raw`, [role]);
      assert.deepEqual(healthPriv, { permitted: role === 'service_role', raw: false });
      const { rows: [priv] } = await db.query(`SELECT has_table_privilege($1,'public.ordinary_artwork_receipts','SELECT') AS permitted,
        has_table_privilege($1,'public.ordinary_artwork_receipts','INSERT,UPDATE,DELETE') AS writes,
        has_table_privilege($1,'artsoul_private.ordinary_registrations','SELECT') AS raw`, [role]);
      assert.deepEqual(priv, { permitted: role === 'service_role', writes: false, raw: false });
    }
  } finally { await db.query('ROLLBACK'); db.release(); }
}

// Called after replaying actual registration coverage into the same disposable database.
export async function checkLiveOrdinaryPublicReceipts(pool) {
  assert.equal(pool.options.host, '127.0.0.1');
  const file = 'docs/testnet/ordinary-auction-1-settlement.json';
  const record = JSON.parse(await readFile(file, 'utf8')), pair = await readReviewedOrdinaryPair(file);
  const providers = ['https://sepolia.base.org','https://base-sepolia-rpc.publicnode.com'].map(sequencedRead);
  const range = await syncOrdinaryHistory({ pool, pair, maxBlocks: 1, providers,
    origin: { fromBlock: record.blockNumber, previousBlockHash: record.mintBlockEvidence.previousBlockHash } });
  assert.equal(range.primarySales, 1);
  const result = await pool.query(`SELECT transaction_hash,sale_hash,first_collector,token_id FROM public.ordinary_artwork_receipts
    WHERE chain_id=$1 AND core_address=$2 AND nft_address=$3 AND artwork_id=$4`,
    [pair.chainId,pair.coreAddress,pair.nftAddress,record.registration.artworkId]);
  assert.deepEqual(result.rows, [{ transaction_hash: record.registration.transactionHash, sale_hash: record.transactionHash,
    first_collector: record.mintBlockEvidence.firstCollector, token_id: record.mintBlockEvidence.tokenId }]);
  return result.rows[0];
}
