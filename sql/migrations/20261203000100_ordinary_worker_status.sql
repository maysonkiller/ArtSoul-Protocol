BEGIN;

-- One replaceable observation. The signed receipts and range histories remain append-only.
CREATE TABLE artsoul_private.ordinary_worker_status (
    chain_id integer NOT NULL CHECK (chain_id = 84532),
    core_address text NOT NULL,
    checked_at timestamptz NOT NULL,
    observed_at timestamptz,
    through_block bigint CHECK (through_block > 0),
    through_hash text CHECK (through_hash ~ '^0x[0-9a-f]{64}$' AND through_hash !~ '^0x0+$'),
    PRIMARY KEY (chain_id, core_address),
    FOREIGN KEY (chain_id, core_address) REFERENCES artsoul_private.ordinary_issuers,
    CHECK (num_nonnulls(observed_at, through_block, through_hash) IN (0, 3))
);
ALTER TABLE artsoul_private.ordinary_worker_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON artsoul_private.ordinary_worker_status FROM PUBLIC, anon, authenticated, service_role;

-- Both checks and the public log are read in one database snapshot. A newer
-- cursor invalidates the last observation until both workers attest again.
CREATE VIEW public.ordinary_worker_checkpoint WITH (security_barrier = true) AS
SELECT h.chain_id, h.core_address, i.nft_address, h.observed_at, h.through_block, h.through_hash,
       r.through_block AS registration_through_block, n.through_block AS nft_through_block,
       e.block_number, e.log_index, e.transaction_hash, e.event_name
  FROM artsoul_private.ordinary_worker_status h
  JOIN artsoul_private.ordinary_issuers i USING (chain_id, core_address)
  JOIN LATERAL (
       SELECT through_block, through_hash FROM artsoul_private.ordinary_registration_ranges
        WHERE (chain_id,core_address) = (h.chain_id,h.core_address) ORDER BY through_block DESC LIMIT 1
  ) r ON (r.through_block,r.through_hash) = (h.through_block,h.through_hash)
  JOIN LATERAL (
       SELECT through_block, through_hash FROM artsoul_private.ordinary_nft_ranges
        WHERE (chain_id,core_address) = (h.chain_id,h.core_address) ORDER BY through_block DESC LIMIT 1
  ) n ON (n.through_block,n.through_hash) = (h.through_block,h.through_hash)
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
REVOKE ALL ON public.ordinary_worker_checkpoint FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_worker_checkpoint TO service_role;
COMMIT;
