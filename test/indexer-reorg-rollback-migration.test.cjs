const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const migrationPath = path.join(
  repoRoot,
  'src',
  'indexer',
  'migrations',
  '014_schema_aware_reorg_rollback.sql'
);

function readMigration() {
  return fs.readFileSync(migrationPath, 'utf8');
}

test('migration 014 guards both optional legacy projection tables', () => {
  const sql = readMigration();

  for (const table of ['indexed_auctions', 'indexed_bids']) {
    assert.match(sql, new RegExp(`to_regclass\\('public\\.${table}'\\) IS NOT NULL`, 'i'));
    assert.match(sql, new RegExp(`EXECUTE 'DELETE FROM public\\.${table} WHERE block_number >= \\$1'`, 'i'));
  }
});

test('migration 014 keeps authoritative V4.1 rollback chain-scoped', () => {
  const sql = readMigration();
  const v41Tables = [
    'v41_artworks',
    'v41_auctions',
    'v41_bids',
    'v41_settlements',
    'v41_resale_listings',
    'v41_resale_history'
  ];

  for (const table of v41Tables) {
    assert.match(
      sql,
      new RegExp(`DELETE FROM public\\.${table}[\\s\\S]*?chain_id = target_chain_id[\\s\\S]*?block_number >= reorg_block`, 'i'),
      `${table} rollback must remain chain-scoped`
    );
  }
});

test('migration 014 deletes outbox references before their contract events', () => {
  const sql = readMigration();
  const outboxIndex = sql.indexOf('DELETE FROM public.outbox_events');
  const contractEventsIndex = sql.indexOf('DELETE FROM public.contract_events');

  assert.ok(outboxIndex >= 0, 'outbox rollback is present');
  assert.ok(contractEventsIndex > outboxIndex, 'contract events are deleted after outbox correlation lookups');
});

test('the tracked migration sequence and setup entry include migrations 014 through 025', async () => {
  const { listIndexerMigrations } = await import('../scripts/apply-migrations.js');
  const migrations = listIndexerMigrations();
  const setupSql = fs.readFileSync(
    path.join(repoRoot, 'src', 'indexer', 'setup-database.sql'),
    'utf8'
  );

  assert.deepEqual(
    migrations.map(migration => migration.number),
    Array.from({ length: 25 }, (_, i) => i + 1)
  );
  assert.match(setupSql, /014_schema_aware_reorg_rollback\.sql/);
  assert.match(setupSql, /015_public_metrics_projection\.sql/);
  assert.match(setupSql, /016_indexer_state_hash\.sql/);
  assert.match(setupSql, /017_event_contract_provenance\.sql/);
  assert.match(setupSql, /018_ordinary_settlement_evidence\.sql/);
  assert.match(setupSql, /019_ordinary_runner_up_observations\.sql/);
  assert.match(setupSql, /020_ordinary_resale_purchases\.sql/);
  assert.match(setupSql, /021_genesis_grant_evidence\.sql/);
  assert.match(setupSql, /022_ordinary_registrations\.sql/);
  assert.match(setupSql, /023_ordinary_primary_credits\.sql/);
  assert.match(setupSql, /024_ordinary_nft_history\.sql/);
  assert.match(setupSql, /025_ordinary_registration_ranges\.sql/);
});
