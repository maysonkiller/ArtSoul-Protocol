CREATE TABLE IF NOT EXISTS artsoul_private.ordinary_registration_ranges (
    chain_id integer NOT NULL CHECK (chain_id = 84532),
    core_address text NOT NULL,
    origin_block bigint NOT NULL CHECK (origin_block > 0),
    origin_previous_hash text NOT NULL CHECK (origin_previous_hash ~ '^0x[0-9a-f]{64}$' AND origin_previous_hash !~ '^0x0+$'),
    from_block bigint NOT NULL CHECK (from_block >= origin_block),
    previous_hash text NOT NULL CHECK (previous_hash ~ '^0x[0-9a-f]{64}$' AND previous_hash !~ '^0x0+$'),
    through_block bigint NOT NULL CHECK (through_block >= from_block AND through_block - from_block < 1000),
    through_hash text NOT NULL CHECK (through_hash ~ '^0x[0-9a-f]{64}$' AND through_hash !~ '^0x0+$'),
    work_count_before numeric(78,0) NOT NULL CHECK (work_count_before >= 0),
    work_count_after numeric(78,0) NOT NULL CHECK (work_count_after - work_count_before BETWEEN 0 AND 100),
    CHECK (from_block <> origin_block OR (work_count_before = 0 AND previous_hash = origin_previous_hash)),
    PRIMARY KEY (chain_id, core_address, through_block),
    UNIQUE (chain_id, core_address, from_block),
    FOREIGN KEY (chain_id, core_address) REFERENCES artsoul_private.ordinary_issuers
);
ALTER TABLE artsoul_private.ordinary_registration_ranges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON artsoul_private.ordinary_registration_ranges FROM PUBLIC;
DO $$
DECLARE api_role text;
BEGIN
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL ON artsoul_private.ordinary_registration_ranges FROM %I', api_role);
    END LOOP;
END;
$$;
DROP TRIGGER IF EXISTS ordinary_registration_ranges_append_only ON artsoul_private.ordinary_registration_ranges;
CREATE TRIGGER ordinary_registration_ranges_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
    ON artsoul_private.ordinary_registration_ranges FOR EACH STATEMENT
    EXECUTE FUNCTION artsoul_private.reject_ordinary_evidence_change();
