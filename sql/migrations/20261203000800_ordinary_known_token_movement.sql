BEGIN;
-- The first-work proof covers a token that has never moved after its mint.
-- New evidence invalidates that claim immediately, including for previous readers.
CREATE OR REPLACE VIEW public.ordinary_catalog_history_receipts WITH (security_barrier=true) AS
SELECT w.*, p.bid_hash,p.bid_block,p.bid_log,p.extended_log,p.bid_time,p.new_deadline,
       CASE WHEN p.complete AND NOT EXISTS (
                     SELECT FROM artsoul_private.ordinary_nft_transfers seen
                     WHERE (seen.chain_id,seen.core_address,seen.token_id)=(w.chain_id,w.core_address,w.token_id)
                       AND (seen.block_number,seen.log_index)>(w.sale_block,w.mint_log)
                  ) AND p.checked_at BETWEEN now()-interval '10 minutes' AND now()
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
-- Keep one copy of the range/transfer reconstruction installed by 00600.
-- Current preview readers can see proved transfers as of H while the next
-- common checkpoint catches up. Older readers cannot label the old owner current.
ALTER VIEW public.ordinary_catalog_token_receipts SET SCHEMA artsoul_private;
REVOKE ALL ON artsoul_private.ordinary_catalog_token_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE VIEW public.ordinary_catalog_token_asof WITH (security_barrier=true) AS
SELECT t.*,
       EXISTS (SELECT FROM artsoul_private.ordinary_nft_transfers n
                WHERE (n.chain_id,n.core_address,n.token_id)=(t.chain_id,t.core_address,t.token_id)
                  AND n.block_number>t.token_through_block) AS transfer_pending
FROM artsoul_private.ordinary_catalog_token_receipts t;
REVOKE ALL ON public.ordinary_catalog_token_asof FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_token_asof TO service_role;

CREATE VIEW public.ordinary_catalog_token_receipts WITH (security_barrier=true) AS
SELECT t.chain_id,t.core_address,t.nft_address,t.artwork_id,t.creator,t.block_number,t.log_index,t.transaction_hash,
       t.auction_id,t.token_id,t.price_wei,t.first_collector,t.sale_hash,t.sale_block,t.sale_log,t.mint_log,t.mint_time,
       t.open_hash,t.open_block,t.open_log,t.open_time,t.start_wei,t.duration_seconds,t.close_log,t.payment_deadline,
       t.metadata_uri_hex,t.catalog_title,t.bid_hash,t.bid_block,t.bid_log,t.extended_log,t.bid_time,t.new_deadline,
       t.history_block,t.history_hash,t.history_time,
       CASE WHEN NOT t.transfer_pending THEN t.token_owner END AS token_owner,
       CASE WHEN NOT t.transfer_pending THEN t.token_last_block END AS token_last_block,
       CASE WHEN NOT t.transfer_pending THEN t.token_last_log END AS token_last_log,
       CASE WHEN NOT t.transfer_pending THEN t.token_through_block END AS token_through_block,
       CASE WHEN NOT t.transfer_pending THEN t.token_through_hash END AS token_through_hash,
       t.token_moved,
       CASE WHEN t.transfer_pending THEN '[]'::jsonb ELSE t.token_movements END AS token_movements
FROM public.ordinary_catalog_token_asof t;
REVOKE ALL ON public.ordinary_catalog_token_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_token_receipts TO service_role;
COMMIT;
