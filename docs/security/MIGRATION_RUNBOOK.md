# Database Migration Runbook

This runbook is the authoritative operational path for the current ArtSoul repository. It is intentionally conservative: production predates the checksum ledger, so no script may guess which migrations were applied.

The five B35 recovery/NFT migrations passed a November 2 local rehearsal against
the actual November 1 archive, including original-data preservation, full-batch
transaction rollback, effective privileges and replay safety. See [the evidence](../audits/B35_ARCHIVE_MIGRATION_REHEARSAL_2026-11-02.md).
On November 9, after fresh independent recovery and rehearsal, all five were
applied atomically and the reviewed Core-only worker activated on the existing
host. See [the current deployment record](../audits/B35_INDEPENDENT_RECOVERY_AND_CORE_CUTOVER_2026-11-09.md).
This does not establish a safe downgrade to the older worker after schema commit.
The same archive now also passes full post-commit logical restoration into a
second isolated database, including inbox state, effective privileges and fresh
recovery-token barriers. See [post-commit evidence](../audits/B35_ARCHIVE_MIGRATION_REHEARSAL_2026-11-02.md#committed-schema-archive-restoration)
and the [operational recovery sequence](#b35-recovery-after-a-committed-schema-change)
below. Core worker cutover is verified; Redis and NFT-writer/ownership activation
remain separate gates. No purge is acknowledged while caching is disabled.

## Ordinary settlement intake

To retain a registration before an auction or mint, select its block-wide `ArtworkRegistered` log index from the receipt. Set `ARTSOUL_ORDINARY_RPC_URL` and `ARTSOUL_ORDINARY_RPC_CHECK_URL` to independent HTTPS endpoints for the reviewed pair.

```sh
node scripts/read-ordinary-receipt.mjs registration reviewed-pair.json BLOCK_NUMBER BLOCK_HASH TX_HASH LOG_INDEX
```

The command compares both providers' finalized receipts, transaction position, issuing contracts and stored work. It reports the creator and the exact metadata URI bytes as hex. After indexer migration 022 is applied to the intended database, supply `ARTSOUL_ORDINARY_DATABASE_URL` and append `--persist` to record that evidence privately. Replaying the same registration returns `inserted: false`. The key includes the chain, Core and artwork ID. The intake does not update the public catalog or its cursor. Registration alone carries no ownership, floor, or mint evidence.

For a completed native resale, identify the block-wide log index of `ResalePurchased` in its receipt. Set `ARTSOUL_ORDINARY_RPC_URL` and `ARTSOUL_ORDINARY_RPC_CHECK_URL` to independent HTTPS endpoints. The following command reads the finalized purchase, the adjacent credit and NFT delivery, the immutable treasury recipients, and the original artwork provenance.

```sh
node scripts/read-ordinary-resale.mjs reviewed-pair.json BLOCK_NUMBER BLOCK_HASH TX_HASH PURCHASE_LOG_INDEX
```

Amounts in the report are credited wei. The buyer in this receipt may have transferred the token again. Use the transfer history for subsequent ownership. A listing or an ordinary wallet transfer does not produce a paid resale.

After indexer migration 020 has been applied to the intended database, set `ARTSOUL_ORDINARY_DATABASE_URL` and append `--persist` to the resale command to store the verified sale. Replay of the same evidence returns `inserted: false`. Conflicting evidence fails atomically. The intake can record a resale before the primary receipt has been imported. The issuer and the immutable token identifiers scope its history. The private operator needs read and insert access on the issuer and resale tables.

After migrations 018 and 023 are available in the intended database, the operator can ingest one finalized sale from a reviewed ordinary Core/NFT pair. Configure independent HTTPS origins in `ARTSOUL_ORDINARY_RPC_URL` and `ARTSOUL_ORDINARY_RPC_CHECK_URL`. With `--read-only` the command requires no database. To import the verified sale and credit, set `ARTSOUL_ORDINARY_DATABASE_URL` to the intended target. The operator needs insert and read access to the private issuer, settlement and primary credit tables.

```sh
node scripts/index-ordinary-settlement.mjs reviewed-pair.json receipt-location.json
```

The settlement, runner-up and token commands accept the private pair register emitted by `prepare-rehearsal-core.mjs --register`. Pass its file path directly after verifying the deployment receipt. The commands use the chain ID and the address and initialized runtime hash of each contract. They discard the custody fields. The compact file format with `chainId`, `coreAddress`, `nftAddress`, `expectedCoreCodeHash` and `expectedNftCodeHash` also works. Mixing both formats in one file fails validation.

The receipt location supplies numeric `blockNumber`, `blockHash`, `transactionHash` and a decimal string `auctionId`. The command reads the RPC finalized boundary, deployment bindings, runtime code and receipt before opening the database transaction. Replaying identical evidence returns `inserted: false`. A disagreement fails the intake and preserves earlier rows. Continuous scanning, public history and deployment activation remain separate release steps.

### Read a runner-up offer

The settlement writer checks the auction's stored artwork, First Collector, buyer and exact wei price against the receipt at the same canonical block hash. For a runner-up purchase it also verifies that the block timestamp falls within the offer deadline. If that block loses canonical status during the read or an acceptance log is omitted, the writer stops before it creates an issuer or sale. Previously committed finalized evidence is append-only. A later contradiction requires investigation and stops further intake for the conflicting evidence.

Use the same reviewed pair file and `ARTSOUL_ORDINARY_RPC_URL` to inspect one auction at a finalized block. Supply the decimal auction ID, decimal block number and block hash. This command requires only RPC read access.

```sh
node scripts/read-ordinary-runner-up.mjs reviewed-pair.json AUCTION_ID BLOCK_NUMBER BLOCK_HASH
```

The final output line contains the pair, block identity, artwork, status and offer terms. An `open` offer identifies the eligible buyer, their bid in wei and the last Unix second at which the contract accepts it. A bid alone gives `not_offered`. After the deadline, `expired` reports the lost right even before anyone records expiry. A completed purchase gives `accepted`. A recorded decline or expiry gives `closed`. Historical terms stay visible and only `open` carries an eligible buyer. A later purchase requires fresh transaction-time checks.

After applying migration 019 to the intended database, append `--persist` and configure `ARTSOUL_ORDINARY_DATABASE_URL` to store the latest observation for that chain, Core and auction. The private database identity needs read and insert access on the issuer registry, plus read, insert and update access on the observations table. Replaying identical evidence returns `changed: false`. An older block, contradictory observations at the same height, or a later reversal of a closed offer fails without changing the row. The stored status describes the reported block. Recheck the current contract and deadline before offering an action. Continuous discovery, durable coverage and recipient notifications remain separate work.

### Verify the token seen by wallets

With the same reviewed pair file and `ARTSOUL_ORDINARY_RPC_URL`, query a minted token at a known finalized block:

```sh
node scripts/check-ordinary-token.mjs reviewed-pair.json TOKEN_ID BLOCK_NUMBER BLOCK_HASH
```

The report identifies the NFT by chain, NFT contract and `tokenId`, and the original work by chain, Core and `artworkId`. The two IDs can differ. The verifier reads both NFT mappings at the same finalized block and rejects a missing or contradictory link. Preserve both contract addresses when comparing releases because different pairs can reuse the same IDs.

The report also includes the owner at that block, creator, First Collector, token URI and royalty recipient. An optional last argument supplies the independently recorded SHA-256 of the published metadata bytes. A missing token, mismatched deployment, block or digest makes the command exit with an error. It requires no signing key or database connection.

## Migration Families

| Location | Purpose | Treatment |
| --- | --- | --- |
| `sql/migrations/001_core_indexer_schema.sql` through `003_resilience_schema.sql` | Base indexer schema | First three migrations in the indexer sequence. Managed by `scripts/apply-migrations.js` for fresh or already-ledgered environments. |
| `src/indexer/migrations/004_*.sql` through `024_*.sql` | Active indexer and deployment-scoped projections | Remaining twenty-one migrations in the same sequence. Managed by `scripts/apply-migrations.js`. |
| Other files in `sql/migrations/` | Feature, auth, AI, moderation, observability, and security changes | Manually reviewed migrations. Their production status must be recorded explicitly; filename order is not an execution plan. |
| `migrations/001_ai_integration.sql` | Early AI integration migration | Historical/manual. Verify schema before use; do not assume it belongs to the indexer 001-014 sequence. |

### Per-file disposition

Every `.sql` file in the three trees appears here. A file that is absent from
this table is unledgered, and `test/migration-ledger-coverage.test.cjs` fails
until it is added. Twelve files, including all four A8 migrations, were absent
before 2026-08-21.

`not recorded` means exactly that: this repository holds no evidence of the
file's production status. It is not a claim that the file was never applied.
Verify against the database before applying or re-applying it.

| File | Disposition |
| --- | --- |
| `sql/migrations/20261125170000_aura_border_setting.sql` | Applied to hosted ArtSoul on November 25 after owner approval. The read RPC returned disabled at revision zero with zero history rows. Catalog checks confirmed RLS, no direct table access for anon, authenticated or service_role, and execution of both scoped RPCs for service_role alone among these roles. Local PostgreSQL 18.4 exercised authorization, revision conflicts and append-only history. Roll back the visual by switching the setting off and retaining the history. |
| `sql/migrations/20261125185000_aura_authority_team.sql` | Applied to the hosted project on November 25. The current Team authority passed the scoped RPC read for the site's origin and Base Sepolia. It returned disabled at revision zero with an empty history. Execution was denied to `anon` and `authenticated` and granted to `service_role`. The RPC rechecks the current authority policy and role together before saving and records the policy version for Team changes. The original administrator write signature remains compatible. |
| `sql/migrations/001_core_indexer_schema.sql` | Indexer sequence 1. Runner-managed. |
| `sql/migrations/002_auction_state_schema.sql` | Indexer sequence 2. Runner-managed. |
| `sql/migrations/003_resilience_schema.sql` | Indexer sequence 3. Runner-managed. |
| `src/indexer/migrations/004_distributed_locks.sql` | Indexer sequence 4. Runner-managed. |
| `src/indexer/migrations/005_event_idempotency.sql` | Indexer sequence 5. Runner-managed. |
| `src/indexer/migrations/006_ownership_observability.sql` | Indexer sequence 6. Runner-managed. |
| `src/indexer/migrations/007_outbox_pattern.sql` | Indexer sequence 7. Runner-managed. |
| `src/indexer/migrations/008_reorg_handling.sql` | Indexer sequence 8. Runner-managed. |
| `src/indexer/migrations/009_event_queue_spillover.sql` | Indexer sequence 9. Runner-managed. |
| `src/indexer/migrations/010_v4_1_event_lifecycle.sql` | Indexer sequence 10. Runner-managed. |
| `src/indexer/migrations/011_discovery_social_signals.sql` | Indexer sequence 11. Runner-managed. |
| `src/indexer/migrations/012_indexer_base_runtime_tables.sql` | Indexer sequence 12. Runner-managed. |
| `src/indexer/migrations/013_chain_scoped_v41_projections.sql` | Indexer sequence 13. Runner-managed. |
| `src/indexer/migrations/014_schema_aware_reorg_rollback.sql` | Indexer sequence 14. **Applied to production** after backup; accepted as backlog A-14. |
| `src/indexer/migrations/015_public_metrics_projection.sql` | Indexer sequence 15. **Applied to production** 2026-07-28; accepted as backlog A-26. |
| `src/indexer/migrations/016_indexer_state_hash.sql` | Indexer sequence 16. **Released via PR #341 / `058d64d`; no live DDL required.** Forward-only repair of the missing runtime column on fresh 001–015 installs. Existing live column already matches. Preserves existing hashes, cursor rows, grants and RLS. See the fresh-bootstrap record below. |
| `src/indexer/migrations/017_event_contract_provenance.sql` | Indexer sequence 17. **Applied and verified 2026-10-25 after protected backup and rollback rehearsal.** Adds nullable actual event-source address and a bounded auction-history index. Historical unknown sources stay NULL; never populate them from current configuration. Source-stamping worker is deployed; a separate receipt-backed recovery restored 14 exact old sources. See the B17 audit record; do not replay completed journals. |
| `src/indexer/migrations/018_ordinary_settlement_evidence.sql` | Indexer sequence 18. Prepared and rehearsed on disposable PostgreSQL. Applied to the ArtSoul Supabase project on November 26 for the Base Sepolia rehearsal. Adds two private append-only tables for reviewed ordinary Core/NFT pairs and their finalized settlements. It creates no public API, backfill or scan cursor. |
| `src/indexer/migrations/019_ordinary_runner_up_observations.sql` | Indexer sequence 19. Keeps one private finalized observation per ordinary auction. The explicit operator intake shares the issuer registry from migration 018. Hosted application and notification delivery remain pending. |
| `src/indexer/migrations/020_ordinary_resale_purchases.sql` | Indexer sequence 20. Records verified native resale deliveries and credited amounts per issuer, token and listing version. Applied to hosted ArtSoul on November 27. Independent SQL readback confirmed RLS, the append-only trigger, zero PUBLIC grants and no table privileges for the three Data API roles. The two approved testnet blocks contained zero resales. |
| `src/indexer/migrations/021_genesis_grant_evidence.sql` | Indexer sequence 21. Private, append-only issuer, receipt and grant evidence for the dedicated Base mainnet Genesis deployment. The [pilot procedure](../canon/CONTRACT_REWORK_PLAN.md#separate-genesis-grant-pilot) describes verified intake and wallet lookup. Hosted rollout and the pilot are pending. |
| `src/indexer/migrations/022_ordinary_registrations.sql` | Indexer sequence 22. Retains a finalized registration per issuing Core and artwork ID, including its URI bytes and event position. Data API roles have no grants. Applied to hosted ArtSoul on December 3. Work 1 matched the independently verified registration, including all 281 URI bytes. |
| `src/indexer/migrations/023_ordinary_primary_credits.sql` | Indexer sequence 23. Stores the finalized primary sale credit with its recipient and log position. Apply before enabling the updated intake and demand report. Applied in the same hosted project as 018. Replaying the first verified receipt retained exactly one primary credit. |
| `src/indexer/migrations/024_ordinary_nft_history.sql` | Indexer sequence 24. Applied to hosted ArtSoul on November 27. The two private append-only tables had RLS, zero PUBLIC grants and no table privileges for the three Data API roles. The authorized intake persisted single-block ranges 64,039,544 and 64,039,545, with one mint and no further transfers. The continuous worker remains off. [Receipts, report and restore instructions](../testnet/ORDINARY_MARKET_REHEARSAL_2026-11-25.md#continuous-transfer-and-primary-sale-intake) |
| `src/indexer/migrations/025_ordinary_registration_ranges.sql` | Indexer sequence 25. Stores private, issuer-scoped checkpoints for registration intake. Install with 018 and 022. A December 2 isolated PostgreSQL replay committed work 1 and resumed through its next empty block. The hosted inspection found the sale and the NFT checkpoint through 64,039,545. Both tables were installed there on December 3. The bounded hosted import retained blocks 63,521,080 and 63,521,081. Continuous operation remains pending. [Replay and operator checks](../testnet/ORDINARY_MARKET_REHEARSAL_2026-11-25.md#private-indexer-replay-of-the-signed-registration) |
| `sql/migrations/auction_notifications.sql` | **Applied, verified and activated 2026-10-25.** B17 private confirmed auction-created/outbid history, read state and category preferences. Requires migration 017 and `artwork_media_reorg.sql`; explicit grants and forced RLS restrict browser access. Protected backup, actual source proof and 43 real-account HTTP interactions on each staged/apex deployment passed before/after the one-flag promotion. On a fresh deployment keep `ARTSOUL_AUCTION_NOTIFICATIONS_ENABLED` off until the same gates pass. See `audits/B17_AUCTION_INBOX_2026-10-25.md`. |
| `sql/migrations/auction_notification_lifecycle.sql` | **Applied, verified and activated 2026-10-25.** Additive B17 v2 lifecycle history and one preference column; v1 functions/keys remain compatible. Protected backup, rollback rehearsal, receipt-backed recovery of five old auction-66 notices, worker rollout and 64 real-account interactions on each final staged/apex release passed. Service-only RPCs validate actual Core/recipient/confirmed source history. Fresh deployments keep `ARTSOUL_AUCTION_LIFECYCLE_ENABLED` off until these gates pass. No automatic event/history replay; do not rerun completed private journals. See `audits/B17_LIFECYCLE_PROFILE_2026-10-25.md` and the indexer session-lock correction. |
| `sql/migrations/auction_notification_reminders.sql` | **Applied, verified and activated 2026-10-25 through PR #353.** Additive B17 v3 private deadline reminders and bounded personal times. Requires v2 lifecycle and its source-proof prerequisites. V1/v2 remain unchanged; first-page materialization is idempotent and adds no service. Protected backup/read validation, rollback rehearsal, actual PostgreSQL/CI, boundary-header worker correction and 105 real-account steps on each staged/apex release passed. On fresh deployments keep `ARTSOUL_AUCTION_REMINDERS_ENABLED` off until these gates pass. Do not replay completed journals. Live due-time delivery and new phone acceptance are not claimed. See `audits/B17_REMINDERS_2026-10-25.md`. |
| `sql/migrations/notification_summary.sql` | **Applied, verified and activated 2026-10-25 through PR #355.** Private unread totals and atomic recipient-owned moderation read state; requires the reminder/lifecycle schema. Adds one partial index and two service-only RPCs, preserves existing v1/v2/v3 functions and preferences. Protected backup/read validation, rollback rehearsal, CI and 83 real-account steps on both staged/apex passed; all 78 prior functions and existing data preserved. On fresh deployments keep `ARTSOUL_NOTIFICATION_SUMMARY_ENABLED` off until these gates pass. No worker update or completed-journal replay. See `audits/B17_NOTIFICATION_INDICATOR_2026-10-25.md`. |
| `sql/migrations/notification_inbox_removal.sql` | **Applied October 26, 10:27 UTC. Do not replay.** B22 recipient-only inbox dismissal; SHA-256 `3747f70602dbf6d6cbc922ef9c6fe4372eecd86cd2b2f87b51855c4013cd02dd`. Protected full/schema backup, archive validation and rollback rehearsal passed against candidate `25ae246` / CI 40306352050. Adds two nullable columns, two indexes and two service-only RPCs; legacy reads/counts exclude dismissed entries. Source events, reports, preferences and existing grants preserved. Staged/apex real-account acceptance passed with guarded restoration. See `audits/B22_INBOX_AND_MODERATION_2026-10-26.md` and the private dated apply journal. |
| `sql/migrations/20261029212603_notification_reorg_identity.sql` | **Applied atomically 2026-11-09; Core worker active.** B35 retains notification identity and recipient read/dismissal state across proven reorg replay. Requires `artwork_media_reorg.sql` and the notification stack through `notification_inbox_removal.sql`, before activation of the corresponding indexer writer. The `artsoul_private.notification_reorg_identities` ledger has forced RLS and no schema/table access for Data API roles, including `service_role`; internal writer/recovery functions also deny their direct execution. Existing protected inbox RPCs retain their service-only interface. Must pass the no-default-grant rehearsal and recovery checks before a separately reviewed deployment. |
| `sql/migrations/20261029220854_recovery_cache_obligation.sql` | **Applied atomically 2026-11-09; Core worker active.** Apply after the notification recovery identity migration and before the matching indexer worker. Adds a nullable purge token to `indexer_state`: existing/new rows are seeded once, rewind rotates it transactionally, and deployment replacement also rearms it. Startup/recovery acknowledges only an actual successful purge under the original leadership, state revision and token. Disabled caching preserves the token; configured cache failure blocks progress. Reapplication preserves acknowledged NULLs and pending tokens. No new table, API grant or worker is enabled. Purge/refill races, CDN caches and full-prefix scan cost remain separate activation gates. |
| `sql/migrations/20261101120000_nft_transfer_coverage.sql` | **Applied atomically 2026-11-09; NFT transfer writer remains disabled.** Apply after `20261029220854_recovery_cache_obligation.sql`. Adds dormant deployment-scoped NFT history coverage and a bounded token journal index. Forced RLS; explicit `service_role` SELECT only; all Data API writes denied. Recovery-token rotation or Core replacement invalidates coverage atomically; purge acknowledgement preserves it. State deletion cascades. The table itself proves no history and enables no reader or worker. A verified origin, contiguous fenced writer, public-read consistency, cache invalidation and recovery acceptance remain required before activation. Real isolated PostgreSQL and no-default-grant tests cover this feature independently of historical default grants. |
| `sql/migrations/20261101130000_verified_nft_owners.sql` | **Applied atomically 2026-11-09; no API consumer enabled.** Apply after NFT coverage. A bounded, stable, invoker-only reader matches exact Core registration/settlement journals, their projection identities and the NFT mint before deriving the latest transfer owner. Only `service_role` may execute it. It reads one consistent snapshot, returns unverified rows for missing/ambiguous history and requires full Core-cursor coverage with acknowledged cache recovery. No old source is filled in and no owner/floor is written. Public API, timeline, filtering and cache integration must be reviewed together before activation; native NFT history still needs its verified origin. |
| `sql/migrations/20261101140000_verified_nft_history.sql` | **Applied atomically 2026-11-09; ownership consumers remain disabled.** Apply after the verified ownership reader. Adds service-only, stable, invoker RPCs for the deployment/cursor boundary, current source-qualified listings and bounded lifecycle/transfer history. Transfers stay within NFT coverage; exact original-Core registration may predate it. Each history stream uses a 201st-row truncation sentinel. Three source-specific journal indexes bound lookup work. No table, public grant, economics or projection writes are added. Enable `ARTSOUL_NFT_OWNERSHIP_ENABLED` only with the reviewed Core/NFT addresses and runtime hashes, complete source-qualified coverage, recovery/cache acknowledgement and API/worker acceptance. Rollback: disable this flag; do not drop recovery evidence or rewrite projections. |
| `sql/migrations/admin_artwork_catalog.sql` | **Applied October 26, 10:30 UTC. Do not replay.** B22 private catalog and reasoned visibility decisions; SHA-256 `c5c4e1834482ed767467799f07f78f90214b6b9479fe88f24f44f503f2ca5eef`. A separate protected backup followed the inbox migration; rollback rehearsal, exact prior-function/access checks and read-only smoke passed. Adds two service-only RPCs and a target index; decisions share the complaint lock, compare exact revisions and cannot bypass active reports. No source/role/audit DML or automatic complaint-count threshold. See `audits/B22_INBOX_AND_MODERATION_2026-10-26.md` and the private dated apply journal. |
| `sql/migrations/a8a_moderation_passkey_foundation.sql` | A8 schema step 1. **Applied 2026-09-30; dormant.** Previously recorded as unapplied/founder-gated. RG-03 activation remains open; see the dated A8 application record below. |
| `sql/migrations/a8b_artwork_report_intake.sql` | A8 schema step 2. **Applied 2026-09-30; dormant.** Previously recorded as unapplied/founder-gated. Public reporting remains disabled. |
| `sql/migrations/a8c_protocol_admin_review.sql` | A8 schema step 3. **Applied 2026-09-30; dormant.** Previously recorded as unapplied/founder-gated. Protocol Admin remains disabled. |
| `sql/migrations/a8d_moderation_safe_recovery.sql` | A8 schema step 4. **Applied 2026-09-30; dormant.** Previously recorded as unapplied/founder-gated. The passkey/recovery gates in `runbooks/A8D_SAFE_RECOVERY.md` remain open. |
| `sql/migrations/a8e_moderation_totp_persistence.sql` | **Applied and verified 2026-10-08.** Encrypted TOTP factors, typed grants, atomic step consumption, persistent throttling and monotonic role-version fencing. Version-bound challenges retain historical rows. The approved 5/300/120 policy was installed separately; physical factor acceptance remains open. See the paired-authority application record below. |
| `sql/migrations/a8f_moderation_dual_wallet_authority.sql` | **Applied and verified 2026-10-08.** Application-authority registry, one-time proposals and audited atomic grants/revocation/rotation/reset. Direct runtime role writes are denied. Grants/resets issue shared 15-minute setup permission. The approved initial pair was seeded separately without creating roles or permissions; no Safe or contract changed. Do not replay. |
| `sql/migrations/a8g_staff_factor_setup.sql` | **Applied and verified 2026-10-08.** Atomic passkey or encrypted TOTP setup shares the same wallet lock and permission. Schema installation created no factor or session. Server encryption configuration and paired routes are deployed; physical setup/recovery and public moderation acceptance remain open. |
| `sql/migrations/a8h_staff_factor_pgcrypto_resolution.sql` | **Applied and independently verified 2026-10-15.** Qualifies three existing pgcrypto calls using the installed extension schema. Repairs authenticator setup HTTP 500 on Supabase without changing roles, factors, grants, function OIDs, owner, ACL or SECURITY DEFINER search paths. Apply after A8g on a fresh installation; do not replay the live operation. Exact prior function definitions and a committed receipt are retained privately. See the October 15 stabilization checkpoint. |
| `sql/migrations/phase18_7a_supabase_security_hardening.sql` | Prior partial classification. Superseded by 18.7b. |
| `sql/migrations/phase18_7b_supabase_security_hardening.sql` | **Applied to production** 2026-07-17 after backup. |
| `sql/migrations/phase18_7c_supabase_storage_hardening.sql` | **Applied to production** 2026-07-17 after backup. |
| `sql/migrations/security_hardening.sql` | **SUPERSEDED, DO NOT APPLY.** |
| `sql/migrations/rls_wallet_fix.sql` | **SUPERSEDED, DO NOT APPLY.** |
| `sql/migrations/phase18_artwork_moderation_visibility.sql` | Staff hide/unhide is live in production (backlog A-20), so its effect is present. The ledger row is `not recorded`; verify before re-applying. |
| `sql/migrations/phase10_auth_final.sql` | `not recorded`. Historical auth migration. |
| `sql/migrations/phase11_ai_core.sql` | `not recorded`. Historical AI migration. |
| `sql/migrations/phase12_correctness.sql` | `not recorded`. Historical correctness migration. |
| `sql/migrations/observability_layer.sql` | `not recorded`. Manual observability migration. |
| `sql/migrations/observability_dashboard.sql` | `not recorded`. Manual observability migration. |
| `sql/migrations/stabilization_layer.sql` | `not recorded`. Manual stabilization migration. |
| `sql/migrations/indexer_dedup_setup.sql` | `not recorded`. Manual deduplication setup. |
| `sql/migrations/collection_launch_services.sql` | **LOCAL DRAFT, DO NOT APPLY.** Added during the September takeover; not applied by this task. Services remain unwired/disabled. Inline RLS/service-role restrictions are statically checked; PostgreSQL execution and newsletter delivery consistency remain unverified. |
| `sql/migrations/20261119150000_collection_origin_reviews.sql` | Applied on November 26. The collection origin register keeps append-only review decisions per chain and collection contract. The server reads the current decision for the matching creator. Review evidence stays private. The first real decision and collection publication require genuine source material. |
| `sql/migrations/20261126185730_profile_identity_reviews.sql` | Applied on November 26 after the collection origin register. The service-only view requires the latest affirmative review for the displayed wallet, profile ID and exact name. |
| `sql/migrations/20261126192603_identity_verification_applications.sql` | Applied on November 26. Hosted read-back confirmed zero initial applications, no browser access to the private table or decision RPC, and no direct service-role update. The production feature flag is `ARTSOUL_PROFILE_IDENTITY_REVIEWS_ENABLED`. The authenticated routes verify the selected wallet and staff session. The database validates the current authority revision at decision time. |
| `sql/migrations/20261126194000_aura_sources.sql` | Applied on November 26. The registry starts empty. A verified appearance administrator or Team member of the active authority pair can add or revoke a publisher or collection through the revision-checked RPC. Set `ARTSOUL_AURA_SOURCES_ENABLED` for the release that includes the admin editor and proof readers. Revocation takes precedence over a deployment-configured publisher. |
| `sql/migrations/20261127021000_founder_frame_sources.sql` | Applied on November 27. Adds personal Founder attribution to the existing reviewed source registry. Enabling a publisher classification atomically retires the other for that wallet and Core. The bounded service-only lookup returns one effective designation. Grants and profile verification retain separate histories. |
| `sql/migrations/20261127130000_governing_team_frame_sources.sql` | Applied on November 27. The current governing Team controls frame designations. Original platform and partner test records remain in history and both have disabled revision 2. A separate database read confirmed zero active designations for the personal test publisher, service-only RPC execution and zero grants from the unconfigured Genesis reader. The public API stopped returning an official frame for work 13. |
| `sql/migrations/20261128120000_artist_wallet_frames.sql` | Applied to hosted ArtSoul on November 28 with owner approval. All six existing source revisions had the same ordered fingerprint before and after. Only the service role can execute the two new functions. Verified governing Team members can assign an artist frame by wallet and network. Installation creates no designation. |
| `sql/migrations/20261202125829_ordinary_public_artwork_receipts.sql` | Applied to the hosted ArtSoul database on December 3. A server-only read returned work 1, NFT 1 and the 0.001 test ETH sale. Verified that the anonymous and authenticated roles have no read grant. Requires indexer migrations 018, 022, 024, 025 and artwork moderation visibility. The service-only view exposes covered registrations and matched mint/settlement receipts for the reviewed Base Sepolia pair. Apply before enabling `ARTSOUL_ORDINARY_RECEIPTS_ENABLED=true` in the target environment. From **Gallery → All works → Base Sepolia registrations**, follow a real issuer-qualified link. Verify a hidden ID is absent from both the paginated list and direct lookup. Disable the flag to stop serving these historical reads. Current ownership, complete lifecycle and the public catalog cutover require separate evidence. |
| `sql/migrations/20261203000100_ordinary_worker_status.sql` | Applied to the hosted ArtSoul database on December 3. The server role can read the view, anonymous and authenticated roles cannot. Initial readback found zero fresh observations. Requires both private indexer streams and the settlement and resale tables. The server role reads a restricted view of a fresh shared checkpoint. The host writes the private observation. Configure the [worker and website](../runbooks/ORDINARY_TESTNET_WORKERS.md#publish-the-worker-observation-to-the-test-website) before enabling the status route. |
| `sql/migrations/20261203000200_ordinary_auction_receipts.sql` | Applied to the existing ArtSoul database on December 3. Two independent Base Sepolia nodes agreed on the opening and closing receipts for auction 1. The private evidence table retains the block hashes and log positions. |
| `sql/migrations/20261203000300_ordinary_catalog_visibility.sql` | Applied after the auction receipt migration on December 3. The server-only catalog returned registration 1 and its settled NFT. The server checks staff access before calling the visibility function. Anonymous and authenticated database roles have no access to the underlying views, journal or function. |
| `sql/migrations/20261203000400_verified_empty_registration_ranges.sql` | Applied on December 3 to the existing ArtSoul database. The reviewed Base Sepolia Core may retain a contiguous empty registration interval of up to 1,000,000 blocks when two independent nodes verify identical endpoint work counts and canonical block hashes. Nonempty intervals retain the 1,000-block bound. Confirmed registration 2 at block 64,109,904 became visible in the issuer-qualified catalog after genuine contiguous coverage reached it. No browser grants or changes to historical registrations. |
| `sql/migrations/20261203000500_first_work_history_checkpoint.sql` | Base Sepolia only. The bounded verifier compares the first paid artwork's bid, extension, token transfers and resale state on two providers. Its server-only view joins the existing moderation-filtered receipt and expires owner verification after ten minutes without a check. Install `artsoul-first-work-history.service` and its timer from `scripts/ordinary-indexer` on the existing worker. The service uses the dedicated TLS database file and verifies only the suffix since the previous finalized checkpoint. New movements or listings leave this bounded history incomplete pending general coverage. |
| `sql/migrations/20261203000600_ordinary_catalog_token_history.sql` | Applied December 3 after the first-work checkpoint. The server-only view joins each visible, proven mint to the latest owner under the fresh general NFT checkpoint. The qualified history reads up to 200 later transfers and explicitly matched paid resales, with a lookahead for truncation. Further auction or listing coverage is reported separately. Enable `ARTSOUL_ORDINARY_TOKEN_HISTORY_ENABLED=true` on the test preview to use it. PostgreSQL verified transfer, resale, stale and hidden cases. Hosted grant checks confirmed only the server can read the view. |
| `sql/migrations/20261203000700_ordinary_verified_asof_checkpoint.sql` | Applied December 3 after the known-movement safeguard (00800). The existing server-only view keeps a jointly verified historical block while fresh. Both immutable ranges must still contain the exact height and hash. Advancing either cursor preserves only the original observation time. No additional database or browser privileges. |
| `sql/migrations/20261203000800_ordinary_known_token_movement.sql` | Applied December 3 ahead of 00700 on the hosted guest index. Immediately suppress current-owner and complete-history claims when an indexed later transfer is known. The as-of receipt reader preserves transfers and matched resales through the last common finalized block. Earlier preview readers continue to see the mint and sale. The optional token reader requires only server SELECT. Can precede 00700 on an existing installation. |
| `sql/migrations/20261125210000_banner_schedule_revisions.sql` | Local rehearsal of private append-only promotion schedules. Hosted rollout, staff authorization and public delivery remain pending. |
| `sql/migrations/20261127031000_banner_terms_reviews.sql` | Isolated PostgreSQL only, after the private schedule migration. Stores authenticated proposal and independent review of the exact terms or award. No Data API grants. Live publication and settlement await acceptance. [Rehearsal](../runbooks/PROMOTED_BANNER_SCHEDULE.md#authenticate-terms-in-an-isolated-rehearsal) |
| `sql/migrations/20261125220000_profile_genesis_serial.sql` | Locally rehearsed after indexer migration 021. The service role can read one verified public Genesis serial for a named wallet and reviewed deployment. Private tables remain inaccessible to Data API roles. Hosted application and feature activation are pending. |
| `sql/migrations/20261125223000_wallet_genesis_frames.sql` | Locally rehearsed after the profile serial and aura border setting migrations. A service-role call checks up to 12 inventory serials for one wallet, reviewed issuer and finalized Base mainnet catalog. It returns matching serials and the caption setting. The profile still returns its lowest serial. Hosted application and the Genesis pilot are pending. |
| `sql/migrations/profile_email_verification.sql` | **Applied 2026-10-03.** Private wallet-bound mailbox verification; email runtime is enabled. Newsletter consent is separate. See the dated feature-schema record below; do not reapply. |
| `sql/migrations/saved_artworks.sql` | **Applied and verified 2026-10-24.** B-13 private wallet/deployment-scoped bookmarks. Fresh full/schema backup read-validated; forced RLS, explicit service-only table/sequence grants and denied client reads verified before commit. PR #337 released, flag activated and real two-account HTTP rehearsal passed. Rollback disables the flag and retains records; see `docs/audits/B13_SAVED_2026-10-24.md`. Do not replay. |
| `sql/migrations/public_artwork_search.sql` | **Applied 2026-10-24 12:57 UTC; protected backup read-validated.** B-14 service-only indexed public title projection, registration/reorg maintenance and bounded search/hydration RPCs. Requires existing profiles and indexer/moderation schema. Deploy the opt-in indexer enrichment helper, reconcile title coverage and confirm active Core before enabling `ARTSOUL_SEARCH_ENABLED`; unavailable originals are not successful title coverage. No protocol or private-profile changes. |
| `sql/migrations/public_artwork_search_current_round.sql` | **Applied 2026-10-24 13:11 UTC; separate protected backup read-validated.** Forward-only B-14 read repair after `public_artwork_search.sql`: Live auctions selects the latest indexed round per work, matching public card hydration when the artwork mapping is absent or stale. A newer closed/expired round excludes older active rounds. Preserves all data, grants, pagination, moderation and deployment guards; no contract change. |
| `sql/migrations/profile_layouts.sql` | **Applied and verified 2026-10-24 14:06 UTC.** B-16 wallet-bound public profile presentation with a versioned allowlist and atomic expected-revision saves. Protected full/schema backup read-validated; forced RLS, service-only SELECT/save-RPC EXECUTE and actual client denial verified. PR #343 released and activated; 28 real two-account HTTP/Storage checks passed, test layouts restored. Rollback disables `ARTSOUL_PROFILE_LAYOUT_ENABLED` and retains records. Do not replay completed journals; see `audits/B16_PROFILE_LAYOUT_UI_2026-10-24.md`. |
| `sql/migrations/artwork_media_identity.sql` | **Applied and verified 2026-10-24.** Private exact-byte catalog and atomic claims. Historical duplicate references are deliberately non-unique. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/artwork_media_preparation.sql` | **Applied and verified 2026-10-24.** Private upload issuance and immutable metadata pins, with explicit service RPC permissions. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/artwork_media_submission.sql` | **Applied and verified 2026-10-24.** Pre-wallet attempt journal and unverified client hash. Unknown attempts are retained without automatic release. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/artwork_media_registration.sql` | **Applied and verified 2026-10-24.** Atomic verified registration/catalog/evidence persistence. The first finalized anchor is preserved. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/artwork_media_reorg.sql` | **Applied and verified 2026-10-24.** Active indexer revision fence on both rollback signatures; only the database owner can roll back. Stale evidence is rejected and affected claims become sticky conflicts. Do not apply older rollback/writer migrations over this fence. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/artwork_media_legacy_intake.sql` | **Applied and verified 2026-10-24.** Owner-only historical intake, bound to a revision captured before fresh chain/media verification. No website execution grant or synthetic historical publication attempts. See the media application record below; schema installation alone does not enable website enforcement. |
| `sql/migrations/launch_service_quotas.sql` | **Applied 2026-10-03.** Quota-only prerequisite for private email; no Collection Launch tables or services were activated. |
| `sql/migrations/artist_support.sql` | **Applied 2026-10-03.** Event-only donation projection and independent message visibility. Live catalog reverified October 7; Donate indexer source connected October 7. Public Donate activation remains separate. |
| `sql/migrations/artist_support_moderation.sql` | **Applied 2026-10-03; moderation dormant.** Existing complaint/review extensions target donation-message text only. No review or visibility decision was made by schema preparation. |
| `sql/migrations/profile_content_moderation.sql` | **Applied to production 2026-11-16.** Applied after `artist_support_moderation.sql`, before PR #484 public profile readers. Adds captured profile complaints, reversible content masks and service-only profile projections; revokes raw browser profile reads. Fresh full backup restore and two applications preserved all data; live counts/checksum and grants verified. Production intake then enabled under the existing quota/authority. See `../audits/B20_PROFILE_CONTENT_REPORTS_2026-11-09.md`. |
| `sql/migrations/20261116112454_eligibility_view_security_invoker.sql` | **Applied to production 2026-11-16.** Changes only the existing eligibility view to caller permissions. Isolated role/RLS/grant tests and a full-archive rehearsal passed. Live definition, owner, ACL, 12 rows and result checksum remained unchanged; anonymous REST reads passed and the security-definer-view advisor error cleared. Other advisories remain separate. See `../audits/ELIGIBILITY_VIEW_SECURITY_INVOKER_2026-11-16.md`. |
| `sql/migrations/20261116115041_profile_notification_read_state.sql` | **Applied and verified 2026-11-16.** Adds profile hide/restore notice types to existing summary, read-state and removal functions. Five isolated PostgreSQL checks and eight ledger checks pass; exact live-body comparison excludes unrelated changes. Live ownership, restricted grants and all notice/report/audit digests were preserved. Both owner UI reads returned 200 and corrected the badge. See `../audits/B20_PROFILE_NOTIFICATION_READ_STATE_2026-11-16.md`. |
| `sql/migrations/20261125175447_notification_summary_skip_read_proofs.sql` | **Tested locally, pending hosted rollout.** Read unread candidates in descending ID order, prove at most 20 per call and stop after 100 distinct verified notices. The local PostgreSQL 17.10 fixture used 238,612 historical blocks and 142 notices. Across three warmed runs the median for an active artist changed from 2,469 to 99 ms, and with all notices read from 3,138 to 2.5 ms. For a recipient with one historical notice and 49 reminders it changed from 40 to 79 ms. The hosted baseline for the private counter was 1,266 ms at the median and 1,321 ms at p95 (97 calls). Collect matched hosted timings and check counts, reminder deadlines, role and grants when rollout is authorized. The [reversal script](../../sql/runbooks/restore_notification_summary_pre_batching.sql) restores only the previous RPC body. |
| `sql/migrations/moderation_report_email_delivery.sql` | **Applied and verified 2026-10-08; separate worker enabled.** One additive service-only table and three RPCs. Fresh protected backup, catalog preflight, exact function bodies/signatures, forced RLS and privileges were checked; report counts were unchanged. Subsequent explicit approvals enabled the restricted host configuration and systemd timer. A real transport test reached the project inbox once despite an exact-key retry; actual complaint-flow acceptance is still open. See `../runbooks/MODERATION_REPORT_EMAIL.md`. |
| `migrations/001_ai_integration.sql` | Historical/manual, third tree. Its `001` prefix does **not** belong to the indexer sequence; the numbering collision with `sql/migrations/001_core_indexer_schema.sql` is real. Verify schema before any use. |

The one-off scripts `scripts/apply-outbox-migration.js`, `scripts/apply-reorg-migration.js`, and `scripts/run-migration-009.js` are historical utilities. Do not use them for new environments because they do not provide a complete sequence, advisory lock, or checksum ledger.

### November 25 notification counter baseline

From 19:21:54 to 19:51:54 UTC, Supabase logged 487 API requests with zero HTTP 4xx or 5xx responses. All 60 calls to `read_notification_summary` exceeded one second of upstream service time. The median was 1,246 ms and p95 was 1,286 ms. The hosted function still matched the November 16 definition. The service role's cumulative PostgreSQL statement statistics showed 4,543 calls averaging 740 ms, with zero JIT functions and zero temporary blocks. The cumulative figures cover a different window from the gateway sample.

From 21:08 to 21:38 UTC, the gateway recorded another 53 calls averaging 1,250 ms with p95 of 1,437 ms. A catalog check at 21:46 UTC still found the November 16 body and no ledger entry for the November 25 migration. The recipient index and the read-state primary key were valid and ready. The main service-role SQL statement had accumulated 4,746 calls averaging 760.4 ms with zero temporary blocks read or written.

Run the [read-only catalog inspection](../../sql/runbooks/inspect_notification_summary_rollout.sql) before and after a separately authorized release or rollback. The preserved November 16 body reports `november_16`, and the batched version reports `november_25_batched`. An unexpected version needs a source comparison. Check both index flags, `SECURITY DEFINER`, the fixed `pg_catalog, public` search path and service-role execution with neither Data API client role allowed. The inspection does not call the counter or access inbox rows.

On isolated PostgreSQL 17.10 the candidate and its function-only rollback passed all 12 behavioral checks. Nine interleaved measurements for a recipient with one historical notice and 49 reminders gave medians of 37.46 ms with the candidate and 37.35 ms with an additional short-page exit. The evidence did not justify adding that exit. The public baseline and these local measurements do not establish a hosted speedup. After an authorized rollout, compare the same workload groups and verify unread counts and payment reminder deadlines.

### Fresh indexer bootstrap repair (2026-10-24)

Running the ordered 001–015 sequence on disposable PostgreSQL reproduced an
initialization failure: `indexer_state.state_hash` did not exist. Migration 001
creates the earlier table; 012 only creates a table if absent and therefore
does not add its runtime column. Forward migration 016 adds the same `VARCHAR(66)
NOT NULL DEFAULT '0x0'` column without editing either historical migration.
The sentinel means no state hash has been stored; it does not reconstruct or
validate historical block hashes. Existing stored hashes are preserved.

The runner and psql setup entry both include 016. The regression covers a fresh
runner installation, real engine initialization/confirmation, checksum-ledger
rerun, and an existing populated table with unchanged cursors, hashes, RLS and
ACLs. No new table, function, policy or grant is introduced, so no new security
classification is required. Production remains a separate reviewed operation:
verify its actual column and migration ledger, preserve a backup, and apply only
the forward repair if needed; never replay 001–015 against an unledgered live
database. Do not drop the column or reset state as routine rollback.

Local validation: bootstrap and ordering PostgreSQL suites pass 11 checks with
no fixture column workaround; security/migration-ledger/reorg/metrics suites
pass 37 checks. No tests were skipped. This is not live migration evidence.

Read-only live inspection on October 24 at 13:29 UTC confirmed the existing
`indexer_state.state_hash` already matches `VARCHAR(66) NOT NULL DEFAULT '0x0'`.
No live DDL or state reset is needed. The forward file remains necessary for
fresh installations and verified older databases lacking this column.

PR #341 candidate `9820329` passed CI `40098495159`: Linux 2,308 checks / two
platform skips, Windows 2,013 checks / 22 Docker skips, 46 contracts per OS;
builds/static checks pass. Merged as `058d64d`. No production migrations were
executed for this repair.

## Media Application Record (2026-10-24)

Scope: the existing Base Sepolia 1/1 website only, under the owner's duplicate-file
requirement and delegated legacy disposition. No economics, contract, mainnet,
artwork deletion or reset. Private operation journals and the dated checkpoint
hold exact file hashes, database catalog evidence and reconciliation outcomes.

- A current full custom backup and schema backup were created, hashed and read
  successfully. No full restore is claimed. The six published media migrations
  were rehearsed in one transaction under a non-superuser owner with BYPASSRLS.
- After independent review, the same six-file transaction committed. Six private
  forced-RLS tables, 13 function signatures and effective grants match rehearsal.
  Anonymous/authenticated access is denied; the service has only the documented
  reads/RPCs. The indexer revision fence became active at commit. Actual worker
  integration passes 37 tests, including stale proof and rollback failure cases.
- Fresh revision 0 was captured before verifying all 36 registrations through
  Alchemy/Tenderly and rereading original bytes. Independent counter/projection
  snapshots remained unchanged. A rollback rehearsal preceded committed intake
  of 32 original identities and their exact finalized evidence. Works 1-4 remain
  unavailable-original exceptions; pairs 6/13, 8/32 and 14/15 retain every work.
- No historical preparations/attempts were fabricated. A subsequent real Data
  API/storage probe created two explicitly labelled preparations and one
  unbroadcast test claim. Renamed known bytes are rejected; metadata is immutable;
  begin permits only one handoff and status/recovery cannot grant a retry.
- Website activation completed in a separate reviewed operation on October 24:
  all three media flags, pinned Core/code/deployment block and two server RPCs
  were configured, then the existing a0f14f4 source was redeployed. Actual apex
  SIWE/HTTP verification passes 13 checks and all nine upload assets match the
  tested build. Browser/device publication and delayed-receipt acceptance remain.
  Before future changes, recheck the live catalog, registration coverage and deployment.
  Direct contract calls can bypass this website guard; four unavailable files,
  re-encoding and future collection editions are outside its guarantee.
- After activation, containment means disabling only new submission and deploying
  the same recovery-capable code. Preserve preparation/recovery, pins, stored
  media, all claims and evidence. Turning preparation off restores the unguarded
  legacy path and is not an acceptable routine rollback. An unknown commit or
  broadcast requires reconciliation, never deletion or automatic replay.

## Security Migration Status

- `security_hardening.sql`: **SUPERSEDED, DO NOT APPLY**. It grants direct authenticated writes that conflict with the current server-write boundary.
- `rls_wallet_fix.sql`: **SUPERSEDED, DO NOT APPLY**. It depends on legacy authenticated JWT wallet claims and direct client writes.
- `phase18_7a_supabase_security_hardening.sql`: prior partial classification.
- `phase18_7b_supabase_security_hardening.sql`: current public-schema classification. Applied to production on 2026-07-17 after backup and pre-change verification. Other environments must still follow the procedure below.
- `phase18_7c_supabase_storage_hardening.sql`: current `storage.objects` policy hardening for the `artworks` bucket. Applied to production on 2026-07-17 after backup and pre-change verification. Other environments must still follow the storage procedure below.

## Production Application Record (2026-07-17)

- A custom-format full backup and a separate schema-only backup were created and validated before any write.
- The complete verification report was captured before and after application.
- Phase 18.7b and Phase 18.7c each committed as one transaction.
- Post-change state: all 37 public tables have RLS enabled and forced; client non-SELECT grants are zero; the artworks bucket has zero direct client write policies and exactly one public read policy, `artsoul_artworks_public_read`.
- Production public API and existing artwork-media reads remained available after application.
- This record does not reconcile the historical migration ledger and does not complete bucket guardrails or authenticated upload/SIWE smoke tests.

## Dormant A8 Application Addendum (2026-09-30)

Under founder authorization, the four exact reviewed A8 migrations committed
in A8a → A8b → A8c → A8d order, one transaction per file. The date is local
Europe/Warsaw; the private journal records the corresponding UTC timestamps.
This addendum supersedes earlier statements that these four migrations were
unapplied; those statements describe the earlier foundation checkpoints.

- The verified dormant schema contains eight A8 tables, seven RPCs and five
  identity sequences. RLS, effective client denial, required service privileges,
  RPC signatures/search paths, indexes, constraints and matching verification
  results passed before commit. All eight new feature tables contained zero
  rows at the recorded verification.
- A full custom-format backup and a separate schema-only export were retained
  with verified hashes. The custom archive could be listed and fully read;
  **no database restore drill was performed**.
- The historical `artsoul_schema_migrations` ledger remains absent. No ledger
  or historical baseline was fabricated; the new operations have a separate
  checksum-bound, per-stage application journal.
- Passkey, Protocol Admin and reporting flags remained disabled. No staff role,
  bootstrap grant, passkey, report, review decision or recovery request was
  created by this schema operation. RG-03 live activation and the deferred real
  passkey/Safe ceremonies remain open.

See [the A8 schema evidence record](../audits/PHASE_A_A8_SCHEMA_2026-09-30.md).
Schema installation is not moderation activation, delivered-notification
acceptance or a Phase A completion decision. Do not rerun these files based on
the historical unapplied wording.

## Feature Schema Application Record (2026-10-03; reconciled October 7)

The private `phase-a-feature-apply-2026-10-03.json` journal records four
committed stages: `launch_service_quotas`, `profile_email_verification`,
`artist_support`, then `artist_support_moderation`. Each exact checksum was
reviewed after protected backups and before its transaction. The operation
finished at 2026-10-02 23:01:55 UTC (October 3 in Europe/Warsaw).

This corrects stale "LOCAL DRAFT, UNAPPLIED" labels; it authorizes no replay.
On October 7, the live Donate tables, constraints, indexes, forced RLS,
client denial, service grants and chain-scoped rollback function were checked
against that recorded source. The Base indexer was updated through Git after
a separate host backup. No schema migration or cursor rewind accompanied
that update. See `../audits/STABILIZATION_CHECKPOINT.md` for release and
runtime evidence. Public feature flags and human acceptance remain separate.

`moderation_report_email_delivery.sql` is a later addition, separately applied
on October 8 with SHA-256
`67435e2b396131bc5bffbccd54b22ff89fb8258ad73c58ec4488463835cab46e`.
The private application journal is
`docs/private/report-email-schema-apply-2026-10-08.json`; validated backup and
manifest are in `docs/private/phase-a-db-backup-report-email-2026-10-08/`.
It did not enable email, create reports, schedule a worker or alter roles.
Do not replay this migration; reconcile the live catalog and journal first.

## Existing Production Database

Do not run `node scripts/apply-migrations.js --apply` against production until the baseline is reconciled.

**October 20 clarification:** the live database already has 18.7b and the newer
A8 authority restrictions. Do not replay 18.7b as a missing-grant repair: its
historical blanket service-role grants would undo A8's RPC-only write boundary.
Keep applied migration files immutable. Any actual live privilege discrepancy
requires a separately reviewed, table-specific forward repair.

1. Create a database backup and a schema-only export using the Supabase-supported backup path.
2. Run `sql/verification/phase_a_security_verification.sql`. Export every result grid with timestamp and project/environment name. Do not include keys.
3. Run `sql/verification/indexer_migration_baseline_001_014.sql` section-by-section. Export every result grid with timestamp and project/environment name. The script opens a read-only transaction and ends with `ROLLBACK`; never replace it with `COMMIT`.
4. Compare the live tables, columns, indexes, functions, and views with indexer migrations 001-014. Record each migration as `verified-present`, `verified-absent`, or `requires-review`.
5. Compare SHA-256 checksums from the dry run:

   ```bash
   node scripts/apply-migrations.js
   ```

6. Do **not** insert ledger rows merely because a similarly named table exists. An operator must verify the complete migration effect and checksum first.
7. Compare the historical 18.7b classification and subsequent feature restrictions with the catalog. Classify newly discovered tables in verification evidence, not by editing an applied migration.
8. If a repair is necessary, review and apply only its explicit forward migration after approval and backup. Existing production does not need 18.7b replay.
9. Re-run the verification file. Expected results:
   - no unclassified application-owned table;
   - no public application table with RLS disabled or not forced;
   - no non-SELECT grant for `anon` or `authenticated`;
   - no client grant on an internal table;
   - no unreviewed client-executable `SECURITY DEFINER` function.
10. Smoke test public reads, profile save, discovery signals, signed upload, moderation access, SIWE sign-in, and indexer health.
11. Only after steps 1-10 are evidenced may the live baseline be entered into `artsoul_schema_migrations`. Baseline insertion is a manual database-owner action and is not automated by this repository.

If any verification result is unexpected, stop. Roll back using the database backup or the transaction before continuing; do not edit production until the classification is understood.

## Supabase Storage Hardening (Phase 18.7c)

This targets `storage.objects` policies for the `artworks` bucket only. It does not modify `storage.buckets` or any object data, and it does not touch other buckets.

Background: signed uploads do not need client write policies. The server creates a short-lived signed upload URL with the service_role key (`src/api/routes/upload/file.js` → `supabaseStorageRest('object/upload/sign/...')` in `src/api/backend.js`). The service_role bypasses RLS, and the signed upload token authorizes the single object write on the storage server. Neither path consults an anon/authenticated INSERT/UPDATE/DELETE policy, so removing those policies does not break uploads. Public reads keep working because the bucket is public and one canonical SELECT policy is retained.

Pre-application (do not skip):

1. Confirm a current database backup exists (the same backup taken for 18.7b is sufficient if nothing changed since).
2. Run section 8 of `sql/verification/phase_a_security_verification.sql`. Export the 8a full inventory, 8b write-policy, 8c select-policy, and 8d aggregate grids with timestamp and environment. Expected before: multiple duplicate SELECT rows and the observed INSERT/UPDATE/DELETE rows; 8d shows `write_policies > 0` and `select_policies > 1`.
3. Review `phase18_7c_supabase_storage_hardening.sql`. If 8a shows a write or artworks SELECT policy whose name is not in the migration's explicit `DROP` list, confirm the defensive sweep would match it (it references the `artworks` bucket in `qual`/`with_check`); if a bucket-agnostic write policy such as `Authenticated users can upload` also serves another bucket, decide and record whether that bucket should keep direct writes before applying.

Application:

4. Apply `phase18_7c_supabase_storage_hardening.sql` manually in the Supabase SQL editor. It is one transaction.

Post-application:

5. Re-run section 8. Expected after: 8b returns zero rows; 8c returns exactly one row, `artsoul_artworks_public_read`; 8d returns `write_policies = 0` and `select_policies = 1`; `storage.buckets` unchanged (artworks still `public = true`).
6. Smoke test, in the deployed app, a wallet-authenticated artwork upload (must still succeed through the server signed-URL path) and an unauthenticated public read of an existing artwork object (must still load).
7. Confirm, using an anon/authenticated client key, that a direct client INSERT/UPDATE/DELETE to `storage.objects` for the artworks bucket is now rejected.

Bucket guardrails (required defense in depth):

8. In the Supabase Storage dashboard, edit the `artworks` bucket. Do not update Supabase-managed `storage.buckets` rows with handwritten SQL.
9. Set the file-size limit to **50 MB** (`52428800` bytes). Keep the project spend cap enabled. This is the public-testnet operational boundary while egress is above the included quota, not a frozen product rule.
10. Set the allowed MIME types to the same boundary enforced by `src/api/routes/upload/file.js`:

    ```text
    image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime,audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/ogg,audio/aac,audio/mp4,application/json
    ```

    `application/json` is required for the metadata upload path. The bucket limit is shared, so the stricter 256 KB metadata limit remains enforced by the server route.
11. Re-run verification section 8 and retain the bucket row showing the expected limit and MIME allowlist. Smoke-test one supported media upload and one metadata upload. Also verify that an unsupported MIME type and an upload larger than 50 MB are rejected.

The application, signing API, and bucket must use `src/config/upload-policy.js` as the reviewed source for this boundary. Reconsidering 100 MB requires a separate Phase C decision after usage remains within budget and resumable uploads are tested; do not raise the global limit by disabling the spend cap as a workaround.

If any post-application result is unexpected, roll back with the transaction or restore from backup; a public bucket with no SELECT policy still serves public downloads, but re-run until 8c shows exactly the canonical policy.

## Fresh Or Already-Ledgered Environment

1. Set a database URL in the process environment. Never put it in the command line or repository.
2. Set a non-secret environment label:

   ```bash
   export ARTSOUL_MIGRATION_ENVIRONMENT=preview
   ```

3. List the exact 001-016 sequence and checksums without modifying the database:

   ```bash
   node scripts/apply-migrations.js
   ```

4. Review the list, then apply intentionally:

   ```bash
   node scripts/apply-migrations.js --apply
   ```

The runner:

- rejects a missing or duplicated sequence number;
- obtains a PostgreSQL advisory lock;
- applies one migration per transaction;
- records source path, SHA-256, environment, timestamp, and database role;
- skips an exact already-applied checksum;
- stops on a changed checksum for an applied migration.

Feature/manual migrations still require an explicit reviewed procedure. The indexer runner does not silently execute every SQL file in the repository.

### Data API defaults after October 30, 2026

[Supabase's official change notice](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
confirms that new `public` tables require explicit grants. Existing grants and
RLS policies remain. The change also affects recreated schemas and previews;
direct PostgreSQL access is separate from the Data API used by ArtSoul's server.

For a **new, empty environment only**:

1. Create the reviewed legacy prerequisites and run indexer 001-016. Apply
   `phase18_artwork_moderation_visibility.sql` before the legacy classifier if
   moderation is part of that environment.
2. Apply 18.7b **after those legacy tables exist, before A8 or other newer
   self-hardening features, and before exposing the environment to clients**.
   Indexer 001-014 by itself grants no Data API access. This historical sequence
   deliberately retains its applied checksums; 18.7b supplies explicit legacy
   grants and RLS. It must not run after the narrower authority/factor grants.
3. Apply only the approved feature migrations in their recorded dependency
   order. New feature migrations must include explicit table grants, RLS and
   any necessary sequence/function permissions in the same migration.
   Grant only approved privileges; do not copy the announcement's illustrative
   authenticated CRUD grants into ArtSoul. Browser writes remain server-routed.
4. Run `sql/verification/phase_a_security_verification.sql`. Section 9 expects
   no missing service read privileges. Section 10 inventories defaults but does
   not require automatic grants to be restored. Absence of direct service writes
   to authority/factor tables is intentional; their protected RPCs perform writes.
5. Run `node --test test/data-api-grants-integration.test.cjs` on a machine with
   Docker Linux containers. It uses disposable PostgreSQL 17 with implicit
   grants revoked before every new feature, verifies positive reads/writes and
   client denials, and preserves the RPC-only authority boundary. A skipped
   Docker test is not execution evidence. A new table migration must join this
   rehearsal or explain its historical classification.

This procedure does not turn historical/manual files into a complete automated
production restore. Reconcile prerequisite schemas against the target catalog;
do not replay old schema drafts over an existing database. The collection service
draft is tested only in the disposable database and remains unapproved for live
application.

October 20 read-only production observation: 61 tables and one view retain
service reads; all 61 tables have enabled and forced RLS. Client roles have no
CRUD write grant and cannot read the checked staff/report/email/donation tables.
Six empty Data API reads (profiles, artworks, reports, staff roles, email and
donations) returned HTTP 200 without retrieving content. Nineteen sequences were
checked; the two authority-owned sequences intentionally deny direct service
usage. Nine authority/factor tables intentionally deny direct service writes,
matching A8e/A8f. No production SQL change is required for the announced rollout,
and none was made. This is an observation of existing objects, not a guarantee
for unreviewed future migrations.

## Production Forward Fix 014

Migration `014_schema_aware_reorg_rollback.sql` replaces only the chain-scoped rollback function. It does not change tables, indexed events, cursors, confirmation depth, or contract data. It prevents rollback from failing when a deployment does not contain the superseded `indexed_auctions` and `indexed_bids` tables.

Production currently predates the checksum ledger. Therefore, do not use `scripts/apply-migrations.js --apply` for this forward fix until the baseline procedure above is complete.

After this migration is merged and the operator has explicit approval to modify production:

1. Create and verify a current database backup.
2. Record the current `indexer_state` row for chain `84532` and the current row counts for `contract_events`, `v41_artworks`, `v41_auctions`, and `v41_bids`.
3. Review and apply only `src/indexer/migrations/014_schema_aware_reorg_rollback.sql` in the Supabase SQL editor. The statement is idempotent because it uses `CREATE OR REPLACE FUNCTION`.
4. Confirm `to_regprocedure('public.rollback_events_from_block(bigint,numeric)')` is present. Do not invoke the rollback function as a smoke test against live indexed blocks.
5. Restart the Base Sepolia indexer and verify `/health` remains healthy, `confirmationDepthSyncError` is null, and indexed cursors continue advancing.
6. Monitor the indexer logs through the next real reorg check. The prior `relation "indexed_auctions" does not exist` and `relation "indexed_bids" does not exist` errors must not recur.

Rollback, if required, is a database restore or a new reviewed forward migration. Do not restore the pre-014 function because it is incompatible with the observed production schema.

## A8 Moderation Activation

October 8 policy supersession: canon 07 replaces the previous independent
bootstrap/Safe-only staff recovery gate with current-pair gasless authorization
for initial factor setup and recovery. The old activation steps below document
the deployed foundation, not instructions to bypass the new policy. Do not
activate the dual-wallet route until the version-bound setup/challenge/factor
and session paths are integrated and the replacement real-device flow passes.

Schema preparation and live moderation activation are separate stages. Under
explicit founder authorization, the reviewed additive A8 schema may be prepared
while RG-03 activation remains blocked. The September 29 founder deferral of
real passkey enrollment and Safe recovery to Phase C does not waive those gates
before the dependent authority is enabled. Consult the dated application record
above before using this procedure; do not repeat already completed migrations.

### Dormant schema preparation

1. Record founder authorization for the target database and the exact reviewed
   migration checksums. Confirm the project, database and authenticated TLS
   connection. Create and validate a full backup and a schema-only export;
   retain the protected restore artifacts, catalog export and migration ledger
   evidence before any write. A missing historical ledger requires explicit
   reconciliation, never an inferred baseline or blind indexer-runner execution.
2. Confirm `ARTSOUL_MODERATION_PASSKEY_ENABLED`,
   `ARTSOUL_PROTOCOL_ADMIN_ENABLED` and `ARTSOUL_REPORTING_ENABLED` remain absent
   or false throughout preparation. Keep Safe recovery configuration unchanged.
   Do not assign staff roles, issue bootstrap grants, enroll credentials, submit
   reports, call review/recovery RPCs or change artwork visibility in this stage.
3. Compare the prerequisite catalog with the reviewed source: the `public`
   schema; `anon`, `authenticated` and `service_role` roles; `pgcrypto` available
   or already installed; the authorized database role's DDL privileges;
   `artsoul_staff_roles`; `v41_artworks` including `chain_id`, `artwork_id` and
   `creator`; `artwork_moderation_visibility`; `artwork_moderation_log`; and
   `public.set_artwork_moderation_visibility(numeric,numeric,boolean,text,text)`.
   Verify full definitions, constraints, indexes, RLS and effective privileges,
   not just object names. The visibility function must remain SECURITY DEFINER
   with fixed `search_path` and service-only execution. Establish each A8
   object's absence or reconcile its existing definition and checksum first;
   `IF NOT EXISTS` is not schema validation. Do not reapply historical visibility
   or security migrations to guess missing prerequisites.
4. Apply, **in this order and one transaction each**:
   `a8a_moderation_passkey_foundation.sql`,
   `a8b_artwork_report_intake.sql`,
   `a8c_protocol_admin_review.sql`,
   `a8d_moderation_safe_recovery.sql`.
   These are feature migrations. `scripts/apply-migrations.js` manages the
   indexer sequence only and must not be pointed at them.
   The four files have no transaction wrapper: the operator must provide
   explicit `BEGIN`/`COMMIT` and roll back on any error. They replace functions
   and some check constraints; new objects and their privilege restrictions
   must commit atomically. Check each stage before proceeding to the next.
5. Run the matching SELECT-only verification file after its schema exists:
   `a8a_passkey_foundation_verification.sql`,
   `a8b_artwork_report_intake_verification.sql`,
   `a8c_protocol_admin_review_verification.sql`, then
   `a8d_moderation_safe_recovery_verification.sql`, all in `sql/verification/`.
   Some queries reference feature tables directly; use catalogs for preflight
   instead of running those queries against absent tables. Also run
   `phase_a_security_verification.sql`, including its effective RPC privilege
   and `search_path` check. The A8 verification files contain no transaction
   wrappers and must not acquire data-changing statements.
6. Accept only the reviewed table/constraint/index/function definitions, forced
   RLS, no effective anon/authenticated table or RPC access, expected service
   grants, no raw authorization-secret columns, and fixed SECURITY DEFINER
   `search_path`. Newly created feature tables must remain empty; archive only
   aggregate counts and catalog evidence, not complaint or credential records.
   Record verified checksums, timestamp, database role and environment in the
   approved migration record. Recheck that all three flags remain off and
   existing public reads remain healthy. An available empty recipient inbox
   proves schema availability, not notification delivery or A8 acceptance.

### Historical foundation activation (superseded for paired authority)

1. Satisfy the activation preconditions in `RESOURCE_GATED_WORK.md` RG-03,
   including final apex-origin acceptance recorded through
   `testnet/RG01_APEX_ORIGIN_SMOKE_CHECKLIST.md`. Dormant schema preparation
   does not satisfy RG-03 or authorize staff access.
2. Only then configure RP ID, origin, the moderation-session secret, the Safe,
   the chain and two independent recovery RPCs. Through the reviewed deployment,
   enable only `ARTSOUL_MODERATION_PASSKEY_ENABLED`; keep Protocol Admin and
   public reporting disabled. Confirm the founder's active staff role, issue the
   one-time audited bootstrap grant, and then enrol and verify
   two independent founder passkeys as described in
   `runbooks/A8A_PASSKEY_FOUNDATION.md`.
3. Complete the A8d recovery ceremony and all 11 mandatory denials in
   `runbooks/A8D_SAFE_RECOVERY.md` section 6 before enabling Protocol Admin or
   public reporting. The recovery route requires the passkey flag above. Run
   destructive fault injection only in the isolated rehearsal environment, not
   against the live database; preserve the runbook's final RP/origin evidence
   requirement. Continue with the admin-then-reporting activation and acceptance
   order in `runbooks/A8_MODERATION_ROLLOUT.md`.

Stop at the first unexpected verification result. Applying a later A8 migration
over an unverified earlier one is the failure this ordering exists to prevent.

### Current paired-authority activation (October 8)

Application record: A8e/A8f/A8g committed and passed transaction-local verification
at 12:20 UTC on October 8 after a fresh protected full/schema backup. Private
journal: `docs/private/staff-factor-schema-apply-2026-10-08.json`. Exact checksums:

- A8e: `14b832a2370b591e0a68bb2f8e7a211cab29996f4cb10e5de410cb0889ed54fe`
- A8f: `f3bf0d9882d4ad1e2610550fe06fa82f6c80c24b86d9ffdb6dd31e0a275f5757`
- A8g: `60f56d21fd114b7d9c57eca78fdd1039bcb104493dc1615dfba9468b7c0aaee3`

Forced RLS, exact function bodies/search paths, service-only execution, denial of
direct role writes, unchanged existing roles and data counts were verified. The
initial paired policy and 5/300/120 TOTP limits were installed in a separate
transaction. No staff role, setup permission, credential or session was created
by these operations. Protected encryption configuration is production-only.
PR #294 and its same-source configuration redeploy are live at `17cfc3c`.
The following procedure records the sequence; **do not repeat steps 1-4 in this
environment**. Actual owner setup/reset and workflow acceptance remain open.

1. Deploy only the reviewed, tested factor/session integration. Before database
   writes, compare current catalogs and migration hashes, create and verify a
   protected full backup, and retain the existing role/factor/audit counts.
   Verify the dated application journal for A8e/A8f/A8g; do not infer installation
   from the four historical A8 migrations. Do not replay bootstrap or Safe journals.
2. Apply A8e, A8f and A8g in that order, verifying each transaction before the
   next. These files already contain transaction wrappers. Check forced RLS,
   service-only RPC execution, fixed search paths and removal of direct runtime
   role writes. Preserve all old credentials and audit records; the new version
   checks reject obsolete factors without deleting them.
   On a fresh installation, follow A8g with A8h to qualify pgcrypto in its installed
   schema. On the existing deployment A8h was already applied October 15; compare
   the committed repair receipt and current function definitions before any action.
3. Seed only the founder-approved current authority pair, apex origin and Base
   Sepolia chain ID in the protected policy. Record the initial policy and exact
   authorized source privately. Seed TOTP policy as 5 attempts / 300 seconds /
   120-second reservation. Generate the server-only 32-byte TOTP encryption key
   and positive key version, retaining a protected recovery copy. Never include
   plaintext keys, factor secrets or authority signatures in public evidence.
4. Keep public reporting, the review workspace and Donate disabled. Retain the
   apex RP/origin and session-secret configuration; enable the dual-wallet and
   passkey foundation gates together only after schema/config verification.
   Confirm unauthenticated and ordinary wallets cannot see authority controls;
   an authority wallet alone cannot read complaints or apply a role change.
5. The owner uses both wallets to approve the exact staff role/setup request.
   Within 15 minutes the selected staff wallet enrolls one chosen method, then
   verifies it. Rehearse a two-signature sign-in reset and replacement, proving
   that the former factor/session cannot return. A software authenticator in
   tests does not substitute for this physical-device/app ceremony.
6. Record real review-workspace acceptance, then enable reporting for the
   authorized end-to-end complaint/review/notification test. Verify inbox
   delivery through the existing idempotent worker. Include donation-message
   moderation before public Donate activation; do not repeat completed payment
   transactions. Complete the beta review only after the remaining actual gates.

Rollback after paired-policy activation must disable staff setup/review/reporting
and preserve evidence while a forward repair is prepared. Do not simply disable
the dual-wallet gate while leaving legacy factor or Safe-recovery routes active:
that would reinstate the superseded authority model. No destructive down migration
or deletion of complaints is part of this procedure.

## Clean Mainnet Database Cutover

This procedure implements the mandatory reset in Canon Bible section 16. It does not amend canon. The preferred production topology is a fresh mainnet Supabase project/database so testnet product state cannot leak into mainnet through an incomplete delete.

1. Preserve the running testnet and its data. Record a separately authorized migration scope and a rollback owner before changing either environment.
2. Inventory the affected database and Storage objects. Restore the retained backup into an isolated environment and verify schema, representative records and media before any destructive action. Record restoration evidence privately.
3. Create final full and schema-only testnet backups. Retain the testnet environment read-only for the approved evidence-retention period.
4. Create a separate mainnet database/project. Apply the reviewed final schema from migration 001 so its checksum ledger is complete from the first migration; do not copy the testnet ledger or infer migration state from table names.
5. Configure only audited Base mainnet contract addresses and deployment start blocks. Start the mainnet indexer from those blocks with an empty product projection.
6. Do not import testnet artworks, auctions, bids, discovery signals, floors, ownership, settlement, trust, moderation outcomes, or derived profile statistics as live mainnet data.
7. Any proposal to preserve non-economic display-only profile fields requires a separate mapped, reviewed, consent-aware migration. It must not preserve testnet reputation, eligibility, balances, ownership, or protocol outcomes.
8. Exercise the complete mainnet smoke lifecycle in the new environment before enabling public writes: wallet sign-in, publish, auction, deposit, settlement, lazy mint, resale, indexer projection, public reads, moderation, and Storage upload/read.
9. Verify there are zero references to testnet contract addresses, RPC networks, object paths, or indexer cursors in the mainnet runtime. Only then switch production traffic.
10. Archive or remove testnet Storage objects and database state only with separate approval after tested backups, retention and rollback evidence are verified. Never treat deletion as the backup strategy.

The migration baseline audit for the current testnet database remains historical evidence. Missing superseded `indexed_auctions`/`indexed_bids` tables are not a reason to recreate them, and migration 014 is the forward compatibility fix for that live V4.1 schema.

## Rollback Policy

Most migrations are forward-only. Do not improvise destructive down migrations on production. For a failed uncommitted migration, the runner rolls back that migration transaction. For a committed migration defect, stop writes, preserve evidence, restore from the approved backup if required, and prepare a new reviewed forward migration.

### B35 recovery after a committed schema change

Keep the recovery schema and run compatible, reviewed worker code. Installing
the older B30 worker over it is not an accepted rollback. A logical database
restore is a separate procedure from rolling back an uncommitted transaction.

1. Quiesce all affected API/database writers, notification/delivery workers and
   legacy cache fillers before restoring data; drain the indexer and disable
   dependent publication and NFT ownership readers. Record the last
   source/cursor boundaries, migration checksums,
   installed code and pending operations. Preserve the failed database before
   choosing a consistent recovery point. Reconcile later writes and external
   side effects; restoring an older archive does not undo a sent email or a
   confirmed blockchain transaction.
2. Restore the complete compatible schema and data, including private
   notification identities, recipient read/dismissal state, recovery tokens and
   NFT coverage. Verify all columns, sequence states, ownership, grants, RLS,
   functions and triggers. Reproduce separately captured role and database
   access configuration rather than granting broad privileges to make a restore
   pass. Storage objects require their own verified backup.
3. Treat the restored database as a new cache boundary. A restored NULL recovery
   token proves only that an older process acknowledged an older purge. While
   writers/readers are stopped, rearm a fresh recovery token for every restored
   deployment through a reviewed, journalled database-owner operation. The
   existing trigger invalidates that deployment's NFT coverage atomically.
   Verify those effects and preserve notification identities and read state.
   Reapplying the migration is **not** this barrier: its intentional idempotency
   preserves acknowledged NULL tokens.
4. Resume only the compatible recovery path under fresh leadership. Verify
   source/deployment pins and the restored chain boundary against RPC evidence;
   perform the required cache invalidation under the current revision/token and
   rebuild bounded NFT history before enabling verified readers. Failed purge
   or missing evidence keeps dependent publication blocked. In-memory caches,
   Redis and CDN responses have separate invalidation/expiry requirements.
5. Verify public/API convergence, duplicate-effect prevention and service health
   before restoring traffic. Record the actual recovery time and any unrecovered
   interval. A local database test supplies neither a production recovery-time
   promise nor evidence for provider cutover, credential recovery or off-site
   durability.

PostgreSQL documents [the scope of `pg_dump`](https://www.postgresql.org/docs/17/app-pgdump.html)
and [restore options](https://www.postgresql.org/docs/17/app-pgrestore.html).
In particular, database-level access metadata is included by the create/restore
path when requested; the project's existing non-create archive rehearsal uses a
separate captured database-access catalog. Supabase confirms that
[database backups do not contain Storage object bytes](https://supabase.com/docs/guides/platform/backups).
