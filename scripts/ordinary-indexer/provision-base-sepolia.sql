-- Run once on the selected, seeded ArtSoul database. The login is enabled by the
-- host provisioner only after it has a protected credential file and verified TLS.
DO $provision$
DECLARE
    t text;
    scope constant text := 'chain_id=84532 AND core_address=''0xc4b756b6e3714e4bab6e7dd4965400f390403cd2''';
BEGIN
    IF NOT EXISTS (SELECT 1 FROM artsoul_private.ordinary_issuers WHERE chain_id=84532
        AND core_address='0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'
        AND nft_address='0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
        AND core_code_hash='0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e'
        AND nft_code_hash='0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac') THEN
        RAISE EXCEPTION 'Missing reviewed Base Sepolia issuer';
    END IF;
    CREATE ROLE artsoul_ordinary_ingest NOLOGIN NOINHERIT CONNECTION LIMIT 5;
    GRANT USAGE ON SCHEMA artsoul_private TO artsoul_ordinary_ingest;
    FOREACH t IN ARRAY ARRAY['ordinary_issuers','ordinary_registration_ranges','ordinary_registrations',
        'ordinary_nft_ranges','ordinary_nft_transfers','ordinary_settlements','ordinary_resale_purchases',
        'ordinary_primary_credits','ordinary_worker_status'] LOOP
        IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=format('artsoul_private.%I',t)::regclass) THEN
            RAISE EXCEPTION 'RLS missing for %', t;
        END IF;
        EXECUTE format('GRANT SELECT, INSERT ON artsoul_private.%I TO artsoul_ordinary_ingest',t);
        EXECUTE format('CREATE POLICY ordinary_worker_read ON artsoul_private.%I FOR SELECT TO artsoul_ordinary_ingest USING (%s)',t,scope);
        EXECUTE format('CREATE POLICY ordinary_worker_append ON artsoul_private.%I FOR INSERT TO artsoul_ordinary_ingest WITH CHECK (%s)',t,scope);
    END LOOP;
    -- FOR UPDATE locks the existing issuer. The append-only trigger and false WITH CHECK prohibit edits.
    GRANT UPDATE(core_address) ON artsoul_private.ordinary_issuers TO artsoul_ordinary_ingest;
    EXECUTE format('CREATE POLICY ordinary_worker_lock ON artsoul_private.ordinary_issuers FOR UPDATE TO artsoul_ordinary_ingest USING (%s) WITH CHECK (false)',scope);
    GRANT UPDATE(checked_at,observed_at,through_block,through_hash) ON artsoul_private.ordinary_worker_status TO artsoul_ordinary_ingest;
    EXECUTE format('CREATE POLICY ordinary_worker_observe ON artsoul_private.ordinary_worker_status FOR UPDATE TO artsoul_ordinary_ingest USING (%s) WITH CHECK (%s)',scope,scope);
    -- A restored store may already have the optional single-work checkpoint migration.
    IF to_regclass('artsoul_private.first_work_history_checkpoint') IS NOT NULL THEN
        GRANT SELECT, INSERT ON artsoul_private.first_work_history_checkpoint TO artsoul_ordinary_ingest;
        GRANT UPDATE(through_block,through_hash,block_time,checked_at,complete)
            ON artsoul_private.first_work_history_checkpoint TO artsoul_ordinary_ingest;
        CREATE POLICY first_work_history_worker ON artsoul_private.first_work_history_checkpoint
            TO artsoul_ordinary_ingest USING(chain_id=84532 AND artwork_id=1) WITH CHECK(chain_id=84532 AND artwork_id=1);
    END IF;
END
$provision$;
