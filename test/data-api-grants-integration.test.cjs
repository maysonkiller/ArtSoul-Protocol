// Rehearse the October 30 Supabase default change in disposable PostgreSQL.
// Never uses DATABASE_URL or connects to an existing database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

const container = `artsoul-data-api-grants-${process.pid}`;
function docker(...args) {
  return execFileSync('docker', args, {encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60000}).trim();
}
let available = false;
try { available = docker('version', '--format', '{{.Server.Os}}') === 'linux'; } catch {}
function query(sql) {
  // The image's temporary initdb server accepts Unix sockets before restarting.
  // TCP is available only on the final server; stay inside this disposable container.
  return execFileSync('docker', ['exec', '-i', '-e', 'PGPASSWORD=local-grants-only', container,
    'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'artsoul',
    '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {input: sql, encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000}).trim();
}
const noImplicitGrants = `
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
`;
const features = [
  'a8a_moderation_passkey_foundation',
  'a8b_artwork_report_intake', 'a8c_protocol_admin_review', 'a8d_moderation_safe_recovery',
  'a8e_moderation_totp_persistence', 'a8f_moderation_dual_wallet_authority',
  'a8g_staff_factor_setup', 'a8h_staff_factor_pgcrypto_resolution', '20261125170000_aura_border_setting', '20261125185000_aura_authority_team',
  'launch_service_quotas', 'profile_email_verification', 'artist_support',
  'artist_support_moderation', 'moderation_report_email_delivery', 'artwork_media_identity', 'artwork_media_preparation',
  'artwork_media_submission', 'artwork_media_registration', 'artwork_media_reorg', 'artwork_media_legacy_intake', 'saved_artworks',
  'public_artwork_search', 'public_artwork_search_current_round', 'profile_layouts', 'auction_notifications', 'auction_notification_lifecycle',
  'auction_notification_reminders', 'notification_summary', 'notification_inbox_removal',
  '20261029212603_notification_reorg_identity', '20261029220854_recovery_cache_obligation',
  '20261101120000_nft_transfer_coverage', '20261101130000_verified_nft_owners', '20261101140000_verified_nft_history',
  '20261202125829_ordinary_public_artwork_receipts', '20261203000100_ordinary_worker_status',
  '20261203000200_ordinary_auction_receipts', '20261203000300_ordinary_catalog_visibility',
  '20261203000400_verified_empty_registration_ranges', '20261203000500_first_work_history_checkpoint',
  '20261203000600_ordinary_catalog_token_history', '20261203000700_ordinary_verified_asof_checkpoint', '20261203000800_ordinary_known_token_movement'
];
// These tables deliberately accept writes only through protected RPCs.
const rpcOnly = [
  'artsoul_staff_roles', 'artsoul_staff_setup_permissions', 'artsoul_staff_totp_policy',
  'artsoul_staff_totp_grants', 'artsoul_staff_totp_factors', 'artsoul_staff_totp_attempts',
  'artsoul_staff_authority_policy', 'artsoul_staff_authority_requests', 'artsoul_staff_authority_events',
  'artwork_media_catalog', 'artwork_media_publications', 'artwork_media_preparations', 'artwork_media_registration_evidence',
  'artwork_media_chain_revisions', 'artwork_media_rewinds', 'profile_layouts',
  'auction_notification_reads', 'auction_notification_preferences'
];
// The indexer writes coverage through its fenced direct PostgreSQL connection.
// No Data API role may create or advance a coverage attestation.
const indexerReadOnly = ['nft_transfer_coverage'];

test('new table migrations must join the no-default-grant rehearsal', async () => {
  // These immutable historical files are covered by the legacy 18.7b
  // classifier, not by assuming platform default grants. New features must
  // join the explicit-grant rehearsal above rather than this exception list.
  const legacy = new Set([
    'migrations/001_ai_integration.sql', 'sql/schema/init_schema.sql',
    'sql/migrations/indexer_dedup_setup.sql', 'sql/migrations/observability_dashboard.sql',
    'sql/migrations/observability_layer.sql', 'sql/migrations/phase10_auth_final.sql',
    'sql/migrations/phase11_ai_core.sql', 'sql/migrations/phase12_correctness.sql',
    'sql/migrations/stabilization_layer.sql'
  ]);
  const covered = new Set(['phase18_artwork_moderation_visibility', 'collection_launch_services', '20261125210000_banner_schedule_revisions', '20261127031000_banner_terms_reviews',
    '20261119150000_collection_origin_reviews', '20261126185730_profile_identity_reviews', '20261126192603_identity_verification_applications',
    '20261126194000_aura_sources', ...features]
    .map(name => `sql/migrations/${name}.sql`));
  const {listIndexerMigrations} = await import('../scripts/apply-migrations.js');
  for (const migration of listIndexerMigrations()) covered.add(migration.sourcePath);
  const missing = [];
  for (const dir of ['migrations', 'sql/schema', 'sql/migrations', 'src/indexer/migrations']) {
    for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.sql'))) {
      const file = `${dir}/${name}`;
      if (!/\bCREATE\s+TABLE\b/i.test(fs.readFileSync(file, 'utf8').replace(/--[^\n]*/g, ''))) continue;
      if (!covered.has(file) && !legacy.has(file)) missing.push(file);
    }
  }
  assert.deepEqual(missing, [], 'rehearse each new table and its explicit grants before release');
});

test('Data API migrations work without implicit table or sequence grants (PostgreSQL 17)', {
  skip: available ? false : 'Docker Linux PostgreSQL is unavailable'
}, async t => {
  let created = false;
  t.after(() => { if (created) docker('rm', '-f', '-v', container); });
  docker('run', '-d', '--rm', '--name', container, '-e', 'POSTGRES_PASSWORD=local-grants-only',
    '-e', 'POSTGRES_DB=artsoul', 'postgres:17');
  created = true;
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { query('SELECT 1;'); ready = true; break; } catch {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  assert.ok(ready, 'disposable PostgreSQL must start');
  query(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    ${noImplicitGrants}
  `);
  const {listIndexerMigrations} = await import('../scripts/apply-migrations.js');
  for (const migration of listIndexerMigrations()) query(migration.sql);
  await t.test('ordinary issuer and sale evidence has no effective Data API table privileges', () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const table of ['ordinary_issuers', 'ordinary_settlements', 'ordinary_runner_up_observations', 'ordinary_resale_purchases', 'ordinary_registrations', 'ordinary_registration_ranges', 'ordinary_primary_credits', 'ordinary_nft_ranges', 'ordinary_nft_transfers']) {
        assert.equal(query(`SELECT has_table_privilege('${role}', 'artsoul_private.${table}',
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN');`), 'f', `${role}: ${table}`);
      }
    }
    for (const migration of ['019_ordinary_runner_up_observations', '020_ordinary_resale_purchases', '022_ordinary_registrations', '023_ordinary_primary_credits']) {
      const table = 'artsoul_private.' + migration.slice(4);
      assert.equal(query(`SELECT relrowsecurity FROM pg_class WHERE oid='${table}'::regclass;`), 't');
      query(`GRANT SELECT ON ${table} TO PUBLIC; GRANT UPDATE ON ${table} TO anon, authenticated, service_role;`);
      query(fs.readFileSync(`src/indexer/migrations/${migration}.sql`, 'utf8'));
      for (const role of ['anon', 'authenticated', 'service_role']) {
        assert.equal(query(`SELECT has_table_privilege('${role}', '${table}', 'SELECT,UPDATE');`), 'f', role);
        assert.throws(() => query(`SET ROLE ${role}; SELECT * FROM ${table} LIMIT 0;`), /permission denied/);
      }
    }
  });
  // Profiles predate the reproducible indexer sequence. Model only its public
  // and OAuth-owned columns needed by the indexed search migration.
  query(`CREATE TABLE profiles(id UUID DEFAULT gen_random_uuid(),created_at TIMESTAMPTZ DEFAULT now(),
    wallet_address TEXT PRIMARY KEY,username TEXT,bio TEXT,avatar_url TEXT,twitter_handle TEXT,
    twitter_username TEXT,twitter_id TEXT,discord_username TEXT,discord_id TEXT);`);
  // This legacy feature precedes the final legacy classifier, unlike A8.
  query(fs.readFileSync('sql/migrations/phase18_artwork_moderation_visibility.sql', 'utf8'));

  await t.test('historical indexer sequence alone needs the explicit hardening step', () => {
    assert.equal(query("SELECT has_table_privilege('service_role','public.v41_artworks','SELECT');"), 'f');
    assert.throws(() => query('SET ROLE service_role; SELECT * FROM public.v41_artworks LIMIT 0;'),
      /permission denied for table v41_artworks/);
    // The newer 015 feature is already self-contained before legacy hardening.
    for (const name of ['v41_public_metrics','v41_public_metric_events','v41_public_metric_participants']) {
      assert.equal(query(`SELECT has_table_privilege('service_role','public.${name}','SELECT');`), 't', name);
    }
  });
  query(fs.readFileSync('sql/migrations/phase18_7b_supabase_security_hardening.sql', 'utf8'));
  await t.test('legacy hardening restores only the approved public reads and server access', () => {
    assert.equal(query("SELECT has_table_privilege('service_role','public.v41_artworks','SELECT');"), 't');
    assert.equal(query("SELECT has_table_privilege('anon','public.v41_artworks','SELECT');"), 't');
    assert.equal(query("SELECT has_table_privilege('anon','public.artwork_social_signals','SELECT');"), 'f');
    query('SET ROLE service_role; SELECT * FROM public.v41_artworks LIMIT 0; RESET ROLE;');
    query('SET ROLE anon; SELECT * FROM public.v41_artworks LIMIT 0; RESET ROLE;');
  });

  // Historical hardening grants defaults to service_role. Revoke them before
  // EVERY feature, so no feature can silently borrow an earlier default grant.
  for (const name of features) {
    query(noImplicitGrants);
    query(fs.readFileSync(`sql/migrations/${name}.sql`, 'utf8'));
  }
  await t.test('long registration intervals require the reviewed issuer and equal endpoint counts', () => {
    const sale = require('../docs/testnet/ordinary-auction-1-settlement.json');
    query(`BEGIN;
      INSERT INTO artsoul_private.ordinary_issuers VALUES (84532,'${sale.coreAddress}','${sale.nftAddress}',
        '${sale.expectedCoreCodeHash}','${sale.expectedNftCodeHash}') ON CONFLICT DO NOTHING;
      DO $test$ DECLARE r artsoul_private.ordinary_registration_ranges; BEGIN
        r := ROW(84532,'${sale.coreAddress}',10,'${sale.blockHash}',100,'${sale.blockHash}',1000100,'${sale.blockHash}',1,1);
        BEGIN INSERT INTO artsoul_private.ordinary_registration_ranges VALUES (r.*); RAISE EXCEPTION 'oversize accepted';
        EXCEPTION WHEN check_violation THEN NULL; END;
        r.through_block := 999999; r.work_count_after := 2;
        BEGIN INSERT INTO artsoul_private.ordinary_registration_ranges VALUES (r.*); RAISE EXCEPTION 'nonempty accepted';
        EXCEPTION WHEN check_violation THEN NULL; END;
        r.work_count_after := 1; INSERT INTO artsoul_private.ordinary_registration_ranges VALUES (r.*);
      END $test$; ROLLBACK;`);
  });
  await t.test('only server reads can access ordinary receipt and health projections', () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const table of ['ordinary_worker_status', 'ordinary_paid_auction_receipts','ordinary_visibility_decisions','active_ordinary_registrations','first_work_history_checkpoint','ordinary_catalog_token_receipts']) {
        assert.equal(query(`SELECT has_table_privilege('${role}','artsoul_private.${table}',
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')`), 'f');
      }
      for (const view of ['ordinary_artwork_receipts', 'ordinary_worker_checkpoint', 'ordinary_artwork_auction_receipts','ordinary_catalog_visibility','ordinary_catalog_receipts','ordinary_catalog_history_receipts','ordinary_catalog_token_receipts','ordinary_catalog_token_asof']) {
        assert.equal(query(`SELECT has_table_privilege('${role}','public.${view}','SELECT')`), role === 'service_role' ? 't' : 'f');
        assert.equal(query(`SELECT has_table_privilege('${role}','public.${view}','INSERT,UPDATE,DELETE')`), 'f');
      }
      assert.equal(query(`SELECT has_function_privilege('${role}',
        'public.review_ordinary_visibility(integer,text,text,numeric,boolean,text,text,timestamptz)','EXECUTE')`),
        role === 'service_role' ? 't' : 'f');
    }
    assert.equal(query("SELECT relrowsecurity FROM pg_class WHERE oid='artsoul_private.ordinary_worker_status'::regclass"), 't');
  });
  await t.test('ordinary catalog moderation is registration-scoped and preserves ambiguous restrictions', () => {
    query(fs.readFileSync('test/fixtures/ordinary-catalog-visibility.sql','utf8'));
    query(fs.readFileSync('test/fixtures/ordinary-first-work-checkpoint.sql','utf8'));
  });
  await t.test('scoped token movements and resale prices require fresh verified coverage', () => {
    query(fs.readFileSync('test/fixtures/ordinary-catalog-token-history.sql','utf8'));
  });
  await t.test('the appearance setting checks the staff and authority revisions in the write transaction', () => {
    query(fs.readFileSync('test/fixtures/aura-border-setting.sql', 'utf8'));
  });
  await t.test('notification recovery ledger and writer stay inaccessible to every Data API role', () => {
    const table = 'artsoul_private.notification_reorg_identities';
    assert.equal(query(`SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
      WHERE oid='${table}'::regclass;`), 't');
    const internalFunctions = [
      'artsoul_private.notification_source_identity(text,text,jsonb,text,boolean)',
      'artsoul_private.detach_reorg_notifications(bigint,numeric)',
      'artsoul_private.mark_deployment_cache_obligation()',
      'artsoul_private.invalidate_nft_transfer_coverage()',
      'public.write_recoverable_notification(text,text,jsonb,text,text,text)'
    ];
    for (const signature of internalFunctions) {
      assert.equal(query(`SELECT prosecdef FROM pg_proc WHERE oid='${signature}'::regprocedure;`), 'f', signature);
    }
    for (const role of ['anon', 'authenticated', 'service_role']) {
      assert.equal(query(`SELECT has_schema_privilege('${role}','artsoul_private','USAGE,CREATE');`), 'f', role);
      assert.equal(query(`SELECT has_table_privilege('${role}','${table}',
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER');`), 'f', role);
      for (const signature of internalFunctions) {
        assert.equal(query(`SELECT has_function_privilege('${role}','${signature}','EXECUTE');`), 'f', `${role}: ${signature}`);
      }
      assert.throws(() => query(`SET ROLE ${role}; SELECT * FROM ${table} LIMIT 0;`),
        /permission denied for schema artsoul_private/);
      assert.throws(() => query(`SET ROLE ${role}; SELECT public.write_recoverable_notification(
        NULL::text,NULL::text,NULL::jsonb,NULL::text,NULL::text,NULL::text);`),
        /permission denied for function write_recoverable_notification/);
    }
  });
  await t.test('all application tables have explicit service reads and forced RLS', () => {
    assert.equal(query(`SELECT c.relname FROM pg_class c WHERE c.relnamespace='public'::regnamespace
      AND c.relkind IN ('r','p') AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity
        OR NOT has_table_privilege('service_role',c.oid,'SELECT'));`), '');
  });
  await t.test('no client can write tables or use sequences', () => {
    assert.equal(query(`SELECT count(*) FROM pg_class c CROSS JOIN (VALUES ('anon'),('authenticated')) r(name)
      WHERE c.relnamespace='public'::regnamespace AND
        ((c.relkind IN ('r','p') AND has_table_privilege(r.name,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))
        OR CASE WHEN c.relkind='S'
          THEN has_sequence_privilege(r.name,c.oid,'USAGE,SELECT,UPDATE') ELSE false END);`), '0');
  });
  await t.test('all feature tables remain private to the server', () => {
    const tables = new Set(['phase18_artwork_moderation_visibility', ...features].flatMap(name => [...fs.readFileSync(`sql/migrations/${name}.sql`, 'utf8')
      .matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map(m => m[1])));
    assert.ok(tables.size >= 20);
    for (const name of tables) {
      assert.equal(query(`SELECT has_table_privilege('anon','public.${name}','SELECT')
        OR has_table_privilege('authenticated','public.${name}','SELECT');`), 'f', name);
    }
  });
  await t.test('authority, factor and publication identity tables remain RPC-only', () => {
    for (const name of [...rpcOnly, ...indexerReadOnly]) {
      assert.equal(query(`SELECT has_table_privilege('service_role','public.${name}','INSERT,UPDATE,DELETE');`), 'f', name);
    }
    assert.throws(() => query('SET ROLE service_role; DELETE FROM public.artsoul_staff_roles WHERE false;'),
      /permission denied for table artsoul_staff_roles/);
    assert.throws(() => query("SET ROLE anon; SELECT public.a8f_create_authority_request(NULL,NULL,NULL,NULL,NULL,NULL);"),
      /permission denied for function a8f_create_authority_request/);
  });
  await t.test('other application tables retain explicit server CRUD grants', () => {
    assert.equal(query(`SELECT c.relname FROM pg_class c
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(name)
      WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
        AND c.relname NOT IN (${[...rpcOnly,...indexerReadOnly].map(name => `'${name}'`).join(',')})
        AND NOT has_table_privilege('service_role',c.oid,p.name);`), '');
  });
  await t.test('server writes still work for a signal, email and identity-backed auth event', () => {
    // All rows are disposable; rollback also prevents accidental fixture coupling.
    query(`BEGIN; SET LOCAL ROLE service_role;
      INSERT INTO artwork_social_signals(artwork_id,wallet_address,signal_type)
        VALUES('1','0x1111111111111111111111111111111111111111','like');
      INSERT INTO profile_email_connections(wallet_address)
        VALUES('0x1111111111111111111111111111111111111111');
      UPDATE profile_email_connections SET updated_at=now();
      DELETE FROM profile_email_connections;
      INSERT INTO artsoul_staff_auth_events(wallet_address,event_type,details)
        VALUES('0x1111111111111111111111111111111111111111','passkey_auth_failure','{}');
      ROLLBACK;`);
  });
  await t.test('only the two RPC-owned authority sequences deny service usage', () => {
    assert.equal(query(`SELECT string_agg(c.relname,',' ORDER BY c.relname) FROM pg_class c
      WHERE c.relnamespace='public'::regnamespace AND CASE WHEN c.relkind='S'
        THEN NOT has_sequence_privilege('service_role',c.oid,'USAGE') ELSE false END;`),
    'artsoul_staff_authority_events_id_seq,artsoul_staff_authorization_version_seq');
  });
  await t.test('unapplied collection draft also grants access explicitly without exposing email', () => {
    query(noImplicitGrants);
    query(fs.readFileSync('sql/migrations/collection_launch_services.sql','utf8'));
    for (const name of ['launch_service_quotas','collection_ai_reviews','email_subscriptions']) {
      assert.equal(query(`SELECT has_table_privilege('service_role','public.${name}','SELECT')
        AND has_table_privilege('service_role','public.${name}','INSERT')
        AND has_table_privilege('service_role','public.${name}','UPDATE')
        AND has_table_privilege('service_role','public.${name}','DELETE')
        AND NOT has_table_privilege('anon','public.${name}','SELECT')
        AND NOT has_table_privilege('authenticated','public.${name}','SELECT');`), 't', name);
    }
  });
  await t.test('the collection review draft supports authoritative reads with no default grants', () => {
    query(noImplicitGrants);
    query(fs.readFileSync('sql/migrations/20261119150000_collection_origin_reviews.sql', 'utf8'));
    query(fs.readFileSync('test/fixtures/collection-origin-reviews.sql', 'utf8'));
  });
  await t.test('the staged banner schedule grants no access to Data API roles', () => {
    query(fs.readFileSync('sql/migrations/20261125210000_banner_schedule_revisions.sql', 'utf8'));
    query(fs.readFileSync('sql/migrations/20261127031000_banner_terms_reviews.sql', 'utf8'));
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const table of ['banner_schedule_revisions', 'banner_terms_reviews']) {
        assert.equal(query(`SELECT has_table_privilege('${role}', 'artsoul_private.${table}',
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`), 'f');
      }
    }
  });
  await t.test('profile identity reviews expose only decision columns with default grants removed', () => {
    query(noImplicitGrants);
    query(fs.readFileSync('sql/migrations/profile_content_moderation.sql', 'utf8'));
    query(fs.readFileSync('sql/migrations/20261126185730_profile_identity_reviews.sql', 'utf8'));
    query("INSERT INTO profiles (wallet_address,username) VALUES ('0x' || repeat('1',40),'Identity fixture')");
    query(fs.readFileSync('test/fixtures/profile-identity-reviews.sql', 'utf8'));
  });
  await t.test('profile and collection requests require independent role-bound decisions and support revocation', () => {
    query(fs.readFileSync('sql/migrations/20261126192603_identity_verification_applications.sql', 'utf8'));
    query(fs.readFileSync('test/fixtures/identity-applications.sql', 'utf8'));
  });
  await t.test('appearance designations bind a publisher to its Core or a collection to its network', () => {
    query(fs.readFileSync('sql/migrations/20261126194000_aura_sources.sql','utf8'));
    query(fs.readFileSync('sql/migrations/20261127021000_founder_frame_sources.sql','utf8'));
    const personal = '0x6ec8c121043357ac231e36d403edabf90ae6989b', core='0x43368f7e2d5f11f4b7e11928d66d3f4a5a4e4cef';
    query(`INSERT INTO artsoul_private.aura_sources(kind,chain_id,scope,address,revision,enabled,actor,role_version,reason)
      VALUES ('platform',84532,'${core}','${personal}',1,true,'fixture',1,'Original trial'),
             ('partner',84532,'','${personal}',1,true,'fixture',1,'Original trial'),
             ('partner',8453,'','${personal}',1,true,'fixture',1,'Other network');`);
    // Current testnet production has neither the Genesis issuer table nor its
    // future mainnet wallet lookup. The frame migration must still install.
    query('ALTER TABLE artsoul_private.genesis_issuers RENAME TO fixture_deferred_genesis_issuers');
    query(fs.readFileSync('sql/migrations/20261127130000_governing_team_frame_sources.sql','utf8'));
    query(fs.readFileSync('sql/migrations/20261128120000_artist_wallet_frames.sql','utf8'));
    assert.equal(query(`SELECT count(*) FROM artsoul_private.aura_sources WHERE address='${personal}' AND
      chain_id=84532 AND revision=2 AND NOT enabled AND actor='migration:20261127130000' AND role_version=0 AND policy_version IS NULL`),'2');
    assert.equal(query(`SELECT count(*) FROM artsoul_private.aura_sources WHERE address='${personal}' AND revision=1 AND enabled AND actor='fixture'`),'3');
    assert.equal(query(`SELECT count(*) FROM artsoul_private.aura_sources WHERE address='${personal}' AND chain_id=8453`),'1');
    query(fs.readFileSync('test/fixtures/aura-sources.sql','utf8'));
    query('ALTER TABLE artsoul_private.fixture_deferred_genesis_issuers RENAME TO genesis_issuers');
    query(fs.readFileSync('sql/migrations/20261125223000_wallet_genesis_frames.sql','utf8'));
    query(fs.readFileSync('test/fixtures/designated-genesis-frames.sql','utf8'));
  });
  await t.test('read-only verification accepts explicit grants and detects drift in review column permissions', () => {
    const report = fs.readFileSync('sql/verification/phase_a_security_verification.sql', 'utf8');
    assert.ok(report.includes('-- 9.'));
    const checks = report.slice(report.indexOf('-- 9.'));
    assert.equal(query(checks), '');
    for (const change of [
      'REVOKE SELECT (verified) ON public.collection_origin_reviews FROM service_role',
      'GRANT SELECT (reason) ON public.collection_origin_reviews TO service_role'
    ]) assert.equal(query(`BEGIN; ${change};\n${checks}\nROLLBACK;`), 'collection_origin_reviews');
    for (const change of [
      'REVOKE SELECT (verified) ON public.profile_identity_reviews FROM service_role',
      'GRANT SELECT (evidence_ref) ON public.profile_identity_reviews TO service_role'
    ]) assert.equal(query(`BEGIN; ${change};\n${checks}\nROLLBACK;`), 'profile_identity_reviews');
  });
});
