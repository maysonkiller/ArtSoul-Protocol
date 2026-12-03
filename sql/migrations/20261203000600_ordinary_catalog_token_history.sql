BEGIN;

-- Only visible registrations with their own proven mint can acquire an owner.
-- The NFT cursor covers transfers and paid resales, not listings or Core auctions.
CREATE VIEW public.ordinary_catalog_token_receipts WITH (security_barrier=true) AS
SELECT w.*, latest.to_wallet AS token_owner, latest.block_number AS token_last_block,
       latest.log_index AS token_last_log, latest.checkpoint AS token_through_block,
       latest.checkpoint_hash AS token_through_hash,
       EXISTS (SELECT FROM artsoul_private.ordinary_nft_transfers seen
                WHERE (seen.chain_id,seen.core_address,seen.token_id)=(w.chain_id,w.core_address,w.token_id)
                  AND (seen.block_number,seen.log_index)>(w.sale_block,w.mint_log)) AS token_moved,
       (SELECT coalesce(jsonb_agg(to_jsonb(event) ORDER BY event.block_number,event.log_index),'[]'::jsonb)
          FROM (
            SELECT t.block_number,t.log_index,t.transaction_hash,t.block_time,t.from_wallet,t.to_wallet,
                   p.price_wei::text AS resale_wei
              FROM artsoul_private.ordinary_nft_transfers t
              JOIN artsoul_private.ordinary_nft_ranges n USING(chain_id,core_address,through_block)
              LEFT JOIN artsoul_private.ordinary_resale_purchases p
                ON (p.chain_id,p.core_address,p.token_id,p.artwork_id,p.creator,p.first_collector)=
                   (t.chain_id,t.core_address,w.token_id,w.artwork_id,w.creator,w.first_collector)
               AND (p.block_number,p.block_hash,p.transaction_hash,p.seller,p.buyer)=
                   (t.block_number,t.block_hash,t.transaction_hash,t.from_wallet,t.to_wallet)
               AND p.log_index=t.log_index-1 AND n.resale_count IS NOT NULL
             WHERE (t.chain_id,t.core_address,t.token_id)=(w.chain_id,w.core_address,w.token_id)
               AND (t.block_number,t.log_index)>(w.sale_block,w.mint_log)
               AND t.through_block<=latest.checkpoint
               AND t.block_number BETWEEN n.from_block AND n.through_block
               AND (t.block_number<>n.through_block OR t.block_hash=n.through_hash)
             ORDER BY t.block_number,t.log_index LIMIT 201
          ) event) AS token_movements
  FROM public.ordinary_catalog_history_receipts w
  LEFT JOIN public.ordinary_worker_checkpoint h
    ON (h.chain_id,h.core_address,h.nft_address)=(w.chain_id,w.core_address,w.nft_address)
   AND h.through_block>=w.sale_block
  LEFT JOIN LATERAL (
       SELECT t.to_wallet,t.block_number,t.log_index,h.through_block AS checkpoint,h.through_hash AS checkpoint_hash
         FROM artsoul_private.ordinary_nft_transfers t
         JOIN artsoul_private.ordinary_nft_ranges n USING(chain_id,core_address,through_block)
        WHERE (t.chain_id,t.core_address,t.token_id)=(w.chain_id,w.core_address,w.token_id)
          AND t.through_block<=h.through_block AND (t.block_number,t.log_index)>=(w.sale_block,w.mint_log)
          AND t.block_number BETWEEN n.from_block AND n.through_block
          AND (t.block_number<>n.through_block OR t.block_hash=n.through_hash)
        ORDER BY t.block_number DESC,t.log_index DESC LIMIT 1
  ) latest ON true;

REVOKE ALL ON public.ordinary_catalog_token_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_token_receipts TO service_role;
COMMIT;
