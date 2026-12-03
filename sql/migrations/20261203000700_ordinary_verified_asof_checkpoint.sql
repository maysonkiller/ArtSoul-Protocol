BEGIN;

-- As-of health requires the exact jointly observed hash in both immutable streams.
-- Later ranges may advance independently while that original observation is still fresh.
CREATE OR REPLACE VIEW public.ordinary_worker_checkpoint WITH (security_barrier = true) AS
SELECT h.chain_id, h.core_address, i.nft_address, h.observed_at, h.through_block, h.through_hash,
       r.through_block AS registration_through_block, n.through_block AS nft_through_block,
       e.block_number, e.log_index, e.transaction_hash, e.event_name
  FROM artsoul_private.ordinary_worker_status h
  JOIN artsoul_private.ordinary_issuers i USING (chain_id, core_address)
  JOIN artsoul_private.ordinary_registration_ranges r
    ON (r.chain_id,r.core_address,r.through_block,r.through_hash)=(h.chain_id,h.core_address,h.through_block,h.through_hash)
  JOIN artsoul_private.ordinary_nft_ranges n
    ON (n.chain_id,n.core_address,n.through_block,n.through_hash)=(h.chain_id,h.core_address,h.through_block,h.through_hash)
  LEFT JOIN LATERAL (
       (SELECT block_number, log_index, transaction_hash, 'ArtworkRegistered' AS event_name
          FROM artsoul_private.ordinary_registrations WHERE (chain_id,core_address) = (h.chain_id,h.core_address)
           AND block_number <= h.through_block ORDER BY block_number DESC, log_index DESC LIMIT 1)
       UNION ALL
       (SELECT block_number, log_index, transaction_hash, 'AuctionSettled'
          FROM artsoul_private.ordinary_settlements WHERE (chain_id,core_address) = (h.chain_id,h.core_address)
           AND block_number <= h.through_block ORDER BY block_number DESC, log_index DESC LIMIT 1)
       UNION ALL
       (SELECT block_number, log_index, transaction_hash, 'ResalePurchased'
          FROM artsoul_private.ordinary_resale_purchases WHERE (chain_id,core_address) = (h.chain_id,h.core_address)
           AND block_number <= h.through_block ORDER BY block_number DESC, log_index DESC LIMIT 1)
       ORDER BY block_number DESC, log_index DESC LIMIT 1
  ) e ON true
 WHERE h.observed_at BETWEEN statement_timestamp() - interval '120 seconds' AND statement_timestamp()
   AND i.core_address = '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'
   AND i.nft_address = '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
   AND i.core_code_hash = '0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e'
   AND i.nft_code_hash = '0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac';

COMMIT;
