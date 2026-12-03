BEGIN;

-- An opening and a close observed in the successful winner's payment transaction.
-- These facts do not certify every intervening event or the current NFT owner.
CREATE TABLE artsoul_private.ordinary_paid_auction_receipts (
    chain_id integer NOT NULL,
    core_address text NOT NULL,
    auction_id numeric(78,0) NOT NULL,
    artwork_id numeric(78,0) NOT NULL,
    open_hash text NOT NULL CHECK (open_hash ~ '^0x[0-9a-f]{64}$' AND open_hash !~ '^0x0+$'),
    open_block bigint NOT NULL CHECK (open_block > 0),
    open_block_hash text NOT NULL CHECK (open_block_hash ~ '^0x[0-9a-f]{64}$' AND open_block_hash !~ '^0x0+$'),
    open_log integer NOT NULL CHECK (open_log >= 0),
    open_time timestamptz NOT NULL,
    start_wei numeric(78,0) NOT NULL CHECK (start_wei > 0),
    duration_seconds integer NOT NULL CHECK (duration_seconds IN (86400,129600,172800)),
    close_hash text NOT NULL CHECK (close_hash ~ '^0x[0-9a-f]{64}$' AND close_hash !~ '^0x0+$'),
    close_block bigint NOT NULL CHECK (close_block >= open_block),
    close_block_hash text NOT NULL CHECK (close_block_hash ~ '^0x[0-9a-f]{64}$' AND close_block_hash !~ '^0x0+$'),
    close_log integer NOT NULL CHECK (close_log >= 0),
    winner text NOT NULL CHECK (winner ~ '^0x[0-9a-f]{40}$' AND winner !~ '^0x0+$'),
    payment_deadline timestamptz NOT NULL,
    PRIMARY KEY (chain_id,core_address,auction_id),
    UNIQUE (chain_id,open_hash,open_log),
    UNIQUE (chain_id,close_hash,close_log),
    FOREIGN KEY (chain_id,core_address,auction_id) REFERENCES artsoul_private.ordinary_settlements,
    FOREIGN KEY (chain_id,core_address,artwork_id) REFERENCES artsoul_private.ordinary_registrations
);
ALTER TABLE artsoul_private.ordinary_paid_auction_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON artsoul_private.ordinary_paid_auction_receipts FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER ordinary_paid_auction_receipts_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON artsoul_private.ordinary_paid_auction_receipts
FOR EACH STATEMENT EXECUTE FUNCTION artsoul_private.reject_ordinary_evidence_change();

-- Reuse the public receipt view's issuer, moderation and verified mint checks.
CREATE VIEW public.ordinary_artwork_auction_receipts WITH (security_barrier = true) AS
SELECT w.*, a.open_hash, a.open_block, a.open_log, a.open_time, a.start_wei,
       a.duration_seconds, a.close_log, a.payment_deadline
  FROM public.ordinary_artwork_receipts w
  LEFT JOIN (
       SELECT p.* FROM artsoul_private.ordinary_paid_auction_receipts p
       JOIN artsoul_private.ordinary_settlements s USING (chain_id,core_address,auction_id,artwork_id)
       WHERE NOT s.runner_up_accepted AND p.close_hash=s.transaction_hash
         AND p.close_block=s.block_number AND p.close_block_hash=s.block_hash
         AND p.winner=s.first_collector AND p.start_wei<=s.price_wei
  ) a ON (a.chain_id,a.core_address,a.auction_id,a.artwork_id)=(w.chain_id,w.core_address,w.auction_id,w.artwork_id)
     AND (a.open_block,a.open_log)>(w.block_number,w.log_index)
     AND (a.open_block,a.open_log)<(w.sale_block,a.close_log)
     AND a.close_log<w.mint_log AND a.open_time<w.mint_time AND a.payment_deadline>w.mint_time;
REVOKE ALL ON public.ordinary_artwork_auction_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_artwork_auction_receipts TO service_role;
COMMIT;
