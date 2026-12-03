BEGIN;
-- One bounded verifier follows the paid rehearsal work; this observation does
-- not advance the general indexer or provide coverage for any other token.
CREATE TABLE artsoul_private.first_work_history_checkpoint (
    chain_id integer PRIMARY KEY CHECK(chain_id=84532),
    core_address text NOT NULL CHECK(core_address='0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'),
    artwork_id numeric(78,0) NOT NULL CHECK(artwork_id=1),
    through_block bigint NOT NULL CHECK(through_block>=64039544),
    through_hash text NOT NULL CHECK(through_hash ~ '^0x[0-9a-f]{64}$' AND through_hash !~ '^0x0+$'),
    block_time timestamptz NOT NULL,
    checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    complete boolean NOT NULL,
    bid_hash text NOT NULL CHECK(bid_hash='0xe486f15933f6892b415e4d5c93d174c459f85268e8ee2a56059dbe2e4aee9b89'),
    bid_block bigint NOT NULL CHECK(bid_block=64030831),
    bid_log integer NOT NULL CHECK(bid_log=1),
    extended_log integer NOT NULL CHECK(extended_log=2),
    bid_time timestamptz NOT NULL,
    new_deadline timestamptz NOT NULL CHECK(new_deadline>bid_time),
    FOREIGN KEY(chain_id,core_address,artwork_id) REFERENCES artsoul_private.ordinary_registrations
);
ALTER TABLE artsoul_private.first_work_history_checkpoint ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON artsoul_private.first_work_history_checkpoint FROM PUBLIC, anon, authenticated, service_role;
-- The installed indexer login can advance only this fixed testnet observation.
-- The bid receipt fields remain immutable after the first insertion.
DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname='artsoul_ordinary_ingest') THEN
        GRANT SELECT, INSERT ON artsoul_private.first_work_history_checkpoint TO artsoul_ordinary_ingest;
        GRANT UPDATE(through_block,through_hash,block_time,checked_at,complete)
            ON artsoul_private.first_work_history_checkpoint TO artsoul_ordinary_ingest;
        CREATE POLICY first_work_history_worker ON artsoul_private.first_work_history_checkpoint
            TO artsoul_ordinary_ingest USING(chain_id=84532) WITH CHECK(chain_id=84532);
    END IF;
END; $$;

CREATE VIEW public.ordinary_catalog_history_receipts WITH (security_barrier=true) AS
SELECT w.*, p.bid_hash,p.bid_block,p.bid_log,p.extended_log,p.bid_time,p.new_deadline,
       CASE WHEN p.complete AND p.checked_at BETWEEN now()-interval '10 minutes' AND now()
                  AND p.block_time BETWEEN now()-interval '2 hours' AND now()
              THEN p.through_block END AS history_block,
       p.through_hash AS history_hash, p.block_time AS history_time
  FROM public.ordinary_catalog_receipts w LEFT JOIN artsoul_private.first_work_history_checkpoint p
    ON (p.chain_id,p.core_address,p.artwork_id)=(w.chain_id,w.core_address,w.artwork_id)
   AND w.token_id=1 AND w.auction_id=1 AND w.nft_address='0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
   AND w.transaction_hash='0xe6e6f19235b714814c40bb1ab20aebd4ff2408f17c9e8bc4f15e1e7ee391eacf'
   AND w.sale_hash='0x07cd8c340164096abdf14f3762e0835254023b794ed7e5e2adfd567cf9864dfa'
   AND w.open_hash='0x9c13f650612551c6a13d0be018ce0cdc44036ba43de0e36e7a8b74f29e45d42d'
   AND w.start_wei=w.price_wei AND w.price_wei=1000000000000000
   AND w.open_block<p.bid_block AND p.bid_block<w.sale_block AND w.sale_block<=p.through_block;
REVOKE ALL ON public.ordinary_catalog_history_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_history_receipts TO service_role;
COMMIT;
