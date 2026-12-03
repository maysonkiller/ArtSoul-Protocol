BEGIN;

-- A deliberately owner-read, service-only view. API roles retain no grants on
-- the evidence tables. No media URI, application profile or mutable ownership
-- is exposed. Moderation is applied within the same snapshot as the receipts.
CREATE VIEW public.ordinary_artwork_receipts WITH (security_barrier = true) AS
SELECT i.chain_id, i.core_address, i.nft_address, r.artwork_id, r.creator,
       r.block_number, r.log_index, r.transaction_hash,
       sale.auction_id, sale.token_id, sale.price_wei, sale.first_collector,
       sale.transaction_hash AS sale_hash, sale.block_number AS sale_block,
       sale.log_index AS sale_log, sale.mint_log, sale.mint_time
  FROM artsoul_private.ordinary_issuers i
  JOIN artsoul_private.ordinary_registrations r USING (chain_id, core_address)
  LEFT JOIN (
       SELECT s.*, t.log_index AS mint_log, t.block_time AS mint_time
         FROM artsoul_private.ordinary_settlements s
         JOIN artsoul_private.ordinary_nft_transfers t
           ON (t.chain_id,t.core_address,t.token_id,t.block_number,t.block_hash,t.transaction_hash) =
              (s.chain_id,s.core_address,s.token_id,s.block_number,s.block_hash,s.transaction_hash)
          AND t.log_index < s.log_index AND t.to_wallet = s.first_collector
          AND t.from_wallet = '0x0000000000000000000000000000000000000000'
         JOIN artsoul_private.ordinary_nft_ranges n
           ON (n.chain_id,n.core_address,n.through_block) = (t.chain_id,t.core_address,t.through_block)
          AND t.block_number BETWEEN n.from_block AND n.through_block
          AND (t.block_number <> n.through_block OR t.block_hash = n.through_hash)
  ) sale ON (sale.chain_id,sale.core_address,sale.artwork_id,sale.creator) =
            (r.chain_id,r.core_address,r.artwork_id,r.creator)
        AND (r.block_number,r.log_index) < (sale.block_number,sale.mint_log)
 WHERE i.chain_id = 84532
   AND i.core_address = '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'
   AND i.nft_address = '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
   AND i.core_code_hash = '0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e'
   AND i.nft_code_hash = '0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac'
   AND EXISTS (
       SELECT 1 FROM artsoul_private.ordinary_registration_ranges b
        WHERE (b.chain_id,b.core_address) = (r.chain_id,r.core_address)
          AND r.block_number BETWEEN b.from_block AND b.through_block
          AND r.artwork_id > b.work_count_before AND r.artwork_id <= b.work_count_after
          AND (r.block_number <> b.through_block OR r.block_hash = b.through_hash)
   )
   AND NOT EXISTS (
       SELECT 1 FROM public.artwork_moderation_visibility v
        WHERE v.chain_id = r.chain_id AND v.artwork_id = r.artwork_id AND v.hidden
   );
REVOKE ALL ON public.ordinary_artwork_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_artwork_receipts TO service_role;
COMMIT;
