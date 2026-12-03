const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modules = Promise.all([
  import('../src/api/backend.js'),
  import('../scripts/apply-migrations.js')
]).then(([backend, migrations]) => ({ ...backend, ...migrations }));

const REPO_ROOT = path.resolve(__dirname, '..');
const wallet = '0x1111111111111111111111111111111111111111';
const nonce = 'f4db5f69-f286-4ad2-a064-9ed1db742d45';
const now = Date.parse('2026-07-16T10:00:00.000Z');

function siweMessage({
  domain = 'artsoul.example',
  uri = 'https://artsoul.example',
  messageNonce = nonce,
  issuedAt = '2026-07-16T10:00:00.000Z'
} = {}) {
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    wallet,
    '',
    'Sign in to ArtSoul.',
    '',
    `URI: ${uri}`,
    'Version: 1',
    'Chain ID: 84532',
    `Nonce: ${messageNonce}`,
    `Issued At: ${issuedAt}`
  ].join('\n');
}

const request = {
  headers: {
    host: 'internal.invalid',
    'x-forwarded-host': 'artsoul.example',
    'x-forwarded-proto': 'https'
  }
};

test('SIWE validation binds the signed message to the request origin, wallet, and nonce', async () => {
  const { normalizeWallet, validateSiweMessage } = await modules;
  const result = validateSiweMessage(request, {
    message: siweMessage(),
    wallet: normalizeWallet(wallet),
    nonce,
    now
  });

  assert.equal(result.origin, 'https://artsoul.example');
  assert.equal(result.chainId, 84532);
});

test('SIWE validation rejects a message signed for another domain', async () => {
  const { validateSiweMessage } = await modules;
  assert.throws(
    () => validateSiweMessage(request, {
      message: siweMessage({ domain: 'attacker.example', uri: 'https://attacker.example' }),
      wallet,
      nonce,
      now
    }),
    error => error.code === 'INVALID_SIWE_MESSAGE'
  );
});

test('SIWE validation rejects a nonce mismatch', async () => {
  const { validateSiweMessage } = await modules;
  assert.throws(
    () => validateSiweMessage(request, {
      message: siweMessage({ messageNonce: 'different-nonce' }),
      wallet,
      nonce,
      now
    }),
    error => error.code === 'INVALID_SIWE_MESSAGE'
  );
});

test('SIWE validation rejects a URI outside the request origin', async () => {
  const { validateSiweMessage } = await modules;
  assert.throws(
    () => validateSiweMessage(request, {
      message: siweMessage({ uri: 'https://attacker.example' }),
      wallet,
      nonce,
      now
    }),
    error => error.code === 'INVALID_SIWE_MESSAGE'
  );
});

test('SIWE validation rejects an issued-at time too far in the future', async () => {
  const { validateSiweMessage } = await modules;
  assert.throws(
    () => validateSiweMessage(request, {
      message: siweMessage({ issuedAt: '2026-07-16T10:06:00.000Z' }),
      wallet,
      nonce,
      now
    }),
    error => error.code === 'INVALID_SIWE_MESSAGE'
  );
});

test('both authentication handlers consume SIWE nonces atomically', () => {
  const vercelHandler = fs.readFileSync(
    path.join(REPO_ROOT, 'src/api/routes/auth/verify.js'),
    'utf8'
  );
  const standaloneServer = fs.readFileSync(
    path.join(REPO_ROOT, 'src/api/server.js'),
    'utf8'
  );

  assert.match(vercelHandler, /method:\s*'PATCH'/);
  assert.match(vercelHandler, /Prefer:\s*'return=representation'/);
  assert.match(standaloneServer, /UPDATE siwe_nonces[\s\S]*used = false[\s\S]*RETURNING nonce/);
});

test('the credentialed standalone API uses an exact CORS allowlist', () => {
  const standaloneServer = fs.readFileSync(
    path.join(REPO_ROOT, 'src/api/server.js'),
    'utf8'
  );

  assert.doesNotMatch(standaloneServer, /origin:\s*true/);
  assert.match(standaloneServer, /apiOrigins\.has\(origin\)/);
});

test('the indexer migration runner covers the complete 001 through 025 sequence', async () => {
  const { listIndexerMigrations } = await modules;
  const migrations = listIndexerMigrations();
  assert.deepEqual(
    migrations.map(migration => migration.number),
    Array.from({ length: 25 }, (_, i) => i + 1)
  );

  const setupSql = fs.readFileSync(path.join(REPO_ROOT, 'src/indexer/setup-database.sql'), 'utf8');
  for (const migration of migrations) {
    assert.match(setupSql, new RegExp(migration.name.replace('.', '\\.')));
  }
});

function createdSqlTables(sql) {
  return [...sql.replace(/--[^\n]*/g, '').matchAll(
    /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:([a-z0-9_]+)\s*\.\s*)?([a-z0-9_]+)/gi
  )].map(match => ({ schema: (match[1] || 'public').toLowerCase(), table: match[2].toLowerCase() }));
}

test('table classification separates explicit private schemas from public and unqualified tables', () => {
  assert.deepEqual(createdSqlTables(`
    CREATE TABLE plain_table(id INT);
    CREATE TABLE IF NOT EXISTS public.public_table(id INT);
    CREATE TABLE IF NOT EXISTS artsoul_private.private_table(id INT);
    -- CREATE TABLE ignored_comment(id INT);
  `), [
    { schema: 'public', table: 'plain_table' },
    { schema: 'public', table: 'public_table' },
    { schema: 'artsoul_private', table: 'private_table' }
  ]);
});

test('Phase 18.7b classifies tracked public tables while private tables have their own hardening', () => {
  const sqlRoots = [
    path.join(REPO_ROOT, 'migrations'),
    path.join(REPO_ROOT, 'sql/migrations'),
    path.join(REPO_ROOT, 'sql/schema'),
    path.join(REPO_ROOT, 'src/indexer/migrations')
  ];
  const createdTables = new Set();
  const privateTables = new Set();

  // Migrations that apply their OWN complete RLS + service-role hardening
  // inline (and are therefore never edited into the historical, already-
  // applied phase18_7b classifier). Each is verified by its own test.
  const SELF_HARDENING_MIGRATIONS = new Set([
    'a8a_moderation_passkey_foundation.sql',
    'a8b_artwork_report_intake.sql',
    'a8c_protocol_admin_review.sql',
    'a8d_moderation_safe_recovery.sql',
    'a8e_moderation_totp_persistence.sql',
    'a8g_staff_factor_setup.sql',
    'a8f_moderation_dual_wallet_authority.sql',
    '015_public_metrics_projection.sql',
    'collection_launch_services.sql',
    'profile_email_verification.sql',
    'saved_artworks.sql',
    'profile_layouts.sql',
    'auction_notifications.sql',
    'public_artwork_search.sql',
    'artwork_media_identity.sql',
    'artwork_media_preparation.sql',
    'artwork_media_registration.sql',
    'artwork_media_reorg.sql',
    'launch_service_quotas.sql',
    'artist_support_moderation.sql',
    'moderation_report_email_delivery.sql',
    'artist_support.sql',
    '20261119150000_collection_origin_reviews.sql',
    '20261126185730_profile_identity_reviews.sql',
    '20261101120000_nft_transfer_coverage.sql', '20261101130000_verified_nft_owners.sql', '20261101140000_verified_nft_history.sql'
  ]);

  for (const root of sqlRoots) {
    for (const name of fs.readdirSync(root).filter(candidate => candidate.endsWith('.sql'))) {
      if (SELF_HARDENING_MIGRATIONS.has(name)) continue;
      const sql = fs.readFileSync(path.join(root, name), 'utf8');
      for (const { schema, table } of createdSqlTables(sql)) {
        if (schema === 'public') createdTables.add(table);
        else privateTables.add(`${schema}.${table}`);
      }
    }
  }

  const hardening = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/migrations/phase18_7b_supabase_security_hardening.sql'),
    'utf8'
  );
  const missing = [...createdTables].filter(table => !hardening.includes(`'${table}'`));
  assert.deepEqual(missing, []);
  // New private tables require an explicit independent hardening test; they
  // must never acquire the historical public-table service grants by accident.
  assert.deepEqual([...privateTables].sort(), ['artsoul_private.aura_border_history', 'artsoul_private.aura_sources', 'artsoul_private.banner_schedule_revisions',
    'artsoul_private.banner_terms_reviews', 'artsoul_private.first_work_history_checkpoint', 'artsoul_private.genesis_grant_batches', 'artsoul_private.genesis_grants', 'artsoul_private.genesis_issuers', 'artsoul_private.identity_applications', 'artsoul_private.notification_reorg_identities',
    'artsoul_private.ordinary_issuers', 'artsoul_private.ordinary_nft_ranges', 'artsoul_private.ordinary_nft_transfers',
    'artsoul_private.ordinary_paid_auction_receipts', 'artsoul_private.ordinary_primary_credits', 'artsoul_private.ordinary_registration_ranges', 'artsoul_private.ordinary_registrations', 'artsoul_private.ordinary_resale_purchases',
    'artsoul_private.ordinary_runner_up_observations', 'artsoul_private.ordinary_settlements', 'artsoul_private.ordinary_visibility_decisions', 'artsoul_private.ordinary_worker_status']);
});

test('collection origin review decisions expose only a restricted read path to the server', () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, 'sql/migrations/20261119150000_collection_origin_reviews.sql'), 'utf8')
    .replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
  const table = 'public.collection_origin_reviews';
  const lookup = 'public.has_collection_origin_review(bigint, text, text)';
  assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`));
  assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`));
  assert.ok(sql.includes(`REVOKE ALL ON ${table} FROM PUBLIC, anon, authenticated, service_role;`));
  assert.ok(sql.includes(`REVOKE ALL ON FUNCTION ${lookup} FROM PUBLIC, anon, authenticated;`));
  assert.ok(sql.includes('REVOKE ALL ON FUNCTION public.preserve_collection_origin_reviews() FROM PUBLIC, anon, authenticated, service_role;'));
  assert.deepEqual(sql.match(/\bGRANT [^;]+;/gi), [
    `GRANT SELECT (chain_id, collection_address, revision, creator_address, verified) ON ${table} TO service_role;`,
    `GRANT EXECUTE ON FUNCTION ${lookup} TO service_role;`
  ]);
  assert.doesNotMatch(sql, /CREATE POLICY|SECURITY DEFINER/i);
});

test('notification recovery identity keeps its ledger and internal writer outside Data API access', () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, 'sql/migrations/20261029212603_notification_reorg_identity.sql'), 'utf8');
  assert.match(sql, /REVOKE ALL ON SCHEMA artsoul_private FROM PUBLIC,anon,authenticated,service_role/);
  assert.match(sql, /ALTER TABLE artsoul_private\.notification_reorg_identities ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE artsoul_private\.notification_reorg_identities FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON artsoul_private\.notification_reorg_identities FROM PUBLIC,anon,authenticated,service_role/);
  for (const signature of [
    'artsoul_private.notification_source_identity(TEXT,TEXT,JSONB,TEXT,BOOLEAN)',
    'artsoul_private.detach_reorg_notifications(BIGINT,NUMERIC)',
    'public.write_recoverable_notification(TEXT,TEXT,JSONB,TEXT,TEXT,TEXT)'
  ]) {
    assert.ok(sql.replace(/\s+/g, ' ').includes(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,anon,authenticated,service_role;`), signature);
  }
  assert.doesNotMatch(sql, /GRANT[^;]*(?:artsoul_private|write_recoverable_notification)/i);
});

test('report email delivery self-hardens state and every delivery RPC', () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, 'sql/migrations/moderation_report_email_delivery.sql'), 'utf8');
  assert.match(sql, /ALTER TABLE public\.moderation_report_email_delivery ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.moderation_report_email_delivery FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.moderation_report_email_delivery FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT ALL ON public\.moderation_report_email_delivery TO service_role/);
  for (const signature of ['claim_moderation_report_email(UUID,TEXT)', 'finish_moderation_report_email(UUID,UUID,BOOLEAN,TEXT)', 'pending_moderation_report_emails()']) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC,anon,authenticated;`));
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION public.${signature} TO service_role;`));
  }
  assert.doesNotMatch(sql, /CREATE POLICY|TO anon|TO authenticated/);
});

test('the unapplied collection service draft keeps all tables and quota RPC private', () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, 'sql/migrations/collection_launch_services.sql'), 'utf8');
  const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)/g)].map(match => match[1]);
  assert.deepEqual(tables, ['launch_service_quotas', 'collection_ai_reviews', 'email_subscriptions']);
  for (const table of tables) assert.ok(sql.includes(`'${table}'`), 'every new table must be in the hardening loop');
  assert.match(sql, /FOREACH t IN ARRAY ARRAY\['launch_service_quotas', 'collection_ai_reviews', 'email_subscriptions'\]/);
  assert.match(sql, /ALTER TABLE public\.%I ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.%I FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.%I FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT ALL ON public\.%I TO service_role/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.consume_launch_service_quota\(text, integer, integer\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.consume_launch_service_quota\(text, integer, integer\) TO service_role/);
  assert.doesNotMatch(sql, /CREATE POLICY|TO anon|TO authenticated/);
});

test('A8a self-hardens its own tables inline so phase18_7b stays immutable', () => {
  const a8a = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/migrations/a8a_moderation_passkey_foundation.sql'),
    'utf8'
  );
  for (const table of [
    'artsoul_staff_passkeys',
    'artsoul_webauthn_challenges',
    'artsoul_staff_enrollment_grants',
    'artsoul_staff_auth_events'
  ]) {
    assert.match(a8a, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`));
    assert.match(a8a, new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`));
    assert.match(a8a, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated;`));
    assert.match(a8a, new RegExp(`GRANT ALL ON public\\.${table} TO service_role;`));
  }
});

test('A8b report intake self-hardens complaint and event data inline', () => {
  const a8b = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/migrations/a8b_artwork_report_intake.sql'),
    'utf8'
  );
  for (const table of ['artwork_reports', 'artwork_report_events']) {
    assert.match(a8b, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`));
    assert.match(a8b, new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`));
    assert.match(a8b, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated;`));
    assert.match(a8b, new RegExp(`GRANT ALL ON public\\.${table} TO service_role;`));
  }
});

test('A8c Protocol Admin review self-hardens its notification ledger inline', () => {
  const a8c = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/migrations/a8c_protocol_admin_review.sql'),
    'utf8'
  );
  assert.match(a8c, /CREATE TABLE IF NOT EXISTS public\.artwork_report_notifications/);
  for (const table of ['artwork_reports', 'artwork_report_events', 'artwork_report_notifications']) {
    assert.match(a8c, new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`));
    assert.match(a8c, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated;`));
    assert.match(a8c, new RegExp(`GRANT ALL ON public\\.${table} TO service_role;`));
  }
  assert.match(a8c, /REVOKE ALL ON FUNCTION public\.review_artwork_report/);
  assert.match(a8c, /GRANT EXECUTE ON FUNCTION public\.review_artwork_report[\s\S]*TO service_role/);
});

test('read-only security verification classifies every A8 table as internal', () => {
  const verification = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/verification/phase_a_security_verification.sql'), 'utf8'
  );
  const tables = new Set();
  for (const file of [
    'a8a_moderation_passkey_foundation.sql',
    'a8b_artwork_report_intake.sql',
    'a8c_protocol_admin_review.sql',
    'a8d_moderation_safe_recovery.sql',
    'a8e_moderation_totp_persistence.sql',
    'a8g_staff_factor_setup.sql',
    'a8f_moderation_dual_wallet_authority.sql'
  ]) {
    const sql = fs.readFileSync(path.join(REPO_ROOT, 'sql/migrations', file), 'utf8');
    for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.([a-z0-9_]+)/gi)) {
      tables.add(match[1]);
    }
  }
  assert.equal(tables.size, 16, 'review any change to the A8 table inventory');
  for (const cte of ['classified', 'internal']) {
    const values = verification.match(new RegExp(`WITH ${cte}\\([a-z_]+\\) AS \\(\\s*VALUES([\\s\\S]*?)\\n\\)`));
    assert.ok(values, `${cte} classification must exist`);
    const classified = new Set([...values[1].matchAll(/\('([a-z0-9_]+)'\)/g)].map(match => match[1]));
    assert.deepEqual([...tables].filter(table => !classified.has(table)), [],
      `${cte} must include all private A8 tables, including the unapplied additions`);
  }
  const statements = verification.replace(/--[^\r\n]*/g, '').split(';').map(part => part.trim()).filter(Boolean);
  assert.ok(statements.length > 0);
  for (const statement of statements) {
    assert.match(statement, /^(SELECT|WITH)\b/i, 'verification must remain read-only');
    assert.doesNotMatch(statement, /\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+public\.|CREATE\s+|ALTER\s+|DROP\s+)\b/i);
  }
});

test('A11 public metrics projection self-hardens its aggregate and backing ledger', () => {
  const verification = fs.readFileSync(path.join(REPO_ROOT, 'sql/verification/phase_a_security_verification.sql'), 'utf8');
  const metrics = fs.readFileSync(
    path.join(REPO_ROOT, 'src/indexer/migrations/015_public_metrics_projection.sql'),
    'utf8'
  );
  for (const table of [
    'v41_public_metric_participants',
    'v41_public_metric_events',
    'v41_public_metrics'
  ]) {
    assert.match(metrics, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`));
    assert.match(metrics, new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY;`));
    assert.match(metrics, new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated;`));
    assert.match(metrics, new RegExp(`GRANT ALL ON public\\.${table} TO service_role;`));
    for (const cte of ['classified', 'internal']) {
      const values = verification.match(new RegExp(`WITH ${cte}\\([a-z_]+\\) AS \\(\\s*VALUES([\\s\\S]*?)\\n\\)`));
      assert.ok(values?.[1].includes(`('${table}')`), `${cte} must include the already-applied metrics table ${table}`);
    }
  }
  assert.match(metrics, /REVOKE ALL ON FUNCTION public\.record_v41_public_metric_event\(/);
  assert.match(metrics, /GRANT EXECUTE ON FUNCTION public\.record_v41_public_metric_event\([\s\S]*TO service_role;/);
});

test('security verification includes private donation, email and draft collection tables', () => {
  const verification = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/verification/phase_a_security_verification.sql'), 'utf8'
  );
  for (const cte of ['classified', 'internal']) {
    const values = verification.match(new RegExp(`WITH ${cte}\\([a-z_]+\\) AS \\(\\s*VALUES([\\s\\S]*?)\\n\\)`));
    for (const table of ['artwork_donations', 'donation_message_visibility', 'profile_email_connections',
      'launch_service_quotas', 'moderation_report_email_delivery', 'collection_ai_reviews', 'email_subscriptions']) {
      assert.ok(values?.[1].includes(`('${table}')`), `${cte} must classify ${table}`);
    }
  }
});

const STORAGE_HARDENING_PATH = 'sql/migrations/phase18_7c_supabase_storage_hardening.sql';

function readStorageHardening() {
  return fs.readFileSync(path.join(REPO_ROOT, STORAGE_HARDENING_PATH), 'utf8');
}

test('Phase 18.7c drops every observed artworks storage policy by name', () => {
  const storage = readStorageHardening();
  const observedPolicies = [
    'Anyone can view artworks',
    'Public Access for artworks',
    'Public can view',
    'Authenticated can upload to artworks',
    'Authenticated users can upload',
    'Authenticated users can upload to artworks',
    'Users can update own files in artworks',
    'Users can delete own files in artworks'
  ];
  for (const policy of observedPolicies) {
    assert.match(
      storage,
      new RegExp(`DROP POLICY IF EXISTS "${policy}" ON storage\\.objects`),
      `expected 18.7c to drop "${policy}"`
    );
  }
});

test('Phase 18.7c retains exactly one artworks SELECT policy and creates no write policy', () => {
  const storage = readStorageHardening();

  // Exactly one CREATE POLICY, and it is a SELECT policy for the artworks bucket.
  const createPolicies = storage.match(/CREATE POLICY/g) || [];
  assert.equal(createPolicies.length, 1);
  assert.match(storage, /artsoul_artworks_public_read/);
  assert.match(storage, /FOR SELECT TO public USING \(bucket_id = %L\)/);

  // No client-facing write policy is (re)created.
  assert.doesNotMatch(storage, /CREATE POLICY[\s\S]*FOR INSERT/i);
  assert.doesNotMatch(storage, /FOR UPDATE/i);
  assert.doesNotMatch(storage, /FOR DELETE/i);
});

test('Phase 18.7c does not modify storage buckets or object data', () => {
  const storage = readStorageHardening();
  // It may mention storage.buckets in comments, but must never mutate it or object rows.
  assert.doesNotMatch(storage, /ALTER\s+TABLE\s+storage\.buckets/i);
  assert.doesNotMatch(storage, /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+storage\.buckets/i);
  assert.doesNotMatch(storage, /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+storage\.objects/i);
});

test('the signed server-side upload flow is preserved', () => {
  const uploadRoute = fs.readFileSync(
    path.join(REPO_ROOT, 'src/api/routes/upload/file.js'),
    'utf8'
  );
  const backend = fs.readFileSync(path.join(REPO_ROOT, 'src/api/backend.js'), 'utf8');

  // Uploads still go through a server-created signed upload URL.
  assert.match(uploadRoute, /object\/upload\/sign\//);
  assert.match(uploadRoute, /assertServiceRoleKey\(\)/);
  // The signing request is made with the Supabase service role key server-side.
  assert.match(backend, /supabaseStorageRest/);
  assert.match(backend, /SUPABASE_SERVICE_ROLE_KEY/);
});

test('the storage verification asserts the post-hardening artworks policy counts', () => {
  const verification = fs.readFileSync(
    path.join(REPO_ROOT, 'sql/verification/phase_a_security_verification.sql'),
    'utf8'
  );
  assert.match(verification, /write_policies/);
  assert.match(verification, /select_policies/);
  assert.match(verification, /schemaname = 'storage'/);
  assert.match(verification, /tablename = 'objects'/);
});
