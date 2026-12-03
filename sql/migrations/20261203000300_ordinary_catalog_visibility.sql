BEGIN;

-- Each decision references one immutable registration. The most recent decision
-- determines visibility. All rows remain available for staff audit.
CREATE TABLE artsoul_private.ordinary_visibility_decisions (
    chain_id integer NOT NULL,
    core_address text NOT NULL,
    artwork_id numeric(78,0) NOT NULL,
    updated_at timestamptz NOT NULL,
    hidden boolean NOT NULL,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    actor_wallet text NOT NULL CHECK (actor_wallet ~ '^0x[0-9a-f]{40}$'),
    PRIMARY KEY (chain_id,core_address,artwork_id,updated_at),
    FOREIGN KEY (chain_id,core_address,artwork_id) REFERENCES artsoul_private.ordinary_registrations
);
ALTER TABLE artsoul_private.ordinary_visibility_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON artsoul_private.ordinary_visibility_decisions FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER ordinary_visibility_decisions_append_only BEFORE UPDATE OR DELETE OR TRUNCATE
    ON artsoul_private.ordinary_visibility_decisions FOR EACH STATEMENT
    EXECUTE FUNCTION artsoul_private.reject_ordinary_evidence_change();

CREATE VIEW artsoul_private.active_ordinary_registrations WITH (security_barrier = true) AS
SELECT r.*, i.nft_address,
       -- Old visibility rows do not carry a contract address. A distinct old
       -- registration known at decision time can be excluded. Missing evidence,
       -- the same registration or the same metadata remains withheld.
       EXISTS (
           SELECT 1 FROM public.artwork_moderation_visibility v
            WHERE v.chain_id=r.chain_id AND v.artwork_id=r.artwork_id AND v.hidden
              AND NOT EXISTS (
                  SELECT 1 FROM public.v41_artworks l JOIN public.contract_events e
                    ON (e.chain_id,e.transaction_hash,e.block_number,e.log_index)=
                       (l.chain_id,l.transaction_hash,l.block_number,l.log_index)
                   AND e.event_name='ArtworkRegistered' AND e.event_data->>'artworkId'=l.artwork_id::text
                   AND lower(e.event_data->>'creator')=lower(l.creator)
                   AND e.event_data->>'metadataURI'=l.metadata_uri
                   AND e.contract_address ~ '^0x[0-9a-f]{40}$' AND e.contract_address<>r.core_address
                  WHERE l.chain_id=r.chain_id AND l.artwork_id=r.artwork_id
                    AND l.indexed_at<=v.hidden_at AND e.indexed_at<=v.hidden_at
                    AND l.transaction_hash<>r.transaction_hash
                    AND convert_to(l.metadata_uri,'UTF8')<>r.metadata_uri
              )
       ) AS archive_hold
  FROM artsoul_private.ordinary_registrations r JOIN artsoul_private.ordinary_issuers i USING (chain_id,core_address)
 WHERE i.chain_id=84532
   AND i.core_address='0xc4b756b6e3714e4bab6e7dd4965400f390403cd2'
   AND i.nft_address='0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
   AND i.core_code_hash='0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e'
   AND i.nft_code_hash='0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac'
   AND EXISTS (
       SELECT 1 FROM artsoul_private.ordinary_registration_ranges b
        WHERE (b.chain_id,b.core_address)=(r.chain_id,r.core_address)
          AND r.block_number BETWEEN b.from_block AND b.through_block
          AND r.artwork_id>b.work_count_before AND r.artwork_id<=b.work_count_after
          AND (r.block_number<>b.through_block OR r.block_hash=b.through_hash)
   );
REVOKE ALL ON artsoul_private.active_ordinary_registrations FROM PUBLIC, anon, authenticated, service_role;

CREATE VIEW public.ordinary_catalog_visibility WITH (security_barrier = true) AS
SELECT r.chain_id,r.core_address,r.nft_address,r.artwork_id,
       (r.archive_hold OR COALESCE(d.hidden,false)) AS hidden, r.archive_hold,
       CASE WHEN d.hidden THEN d.reason END AS hidden_reason,
       CASE WHEN d.hidden THEN d.actor_wallet END AS hidden_by,
       CASE WHEN d.hidden THEN d.updated_at END AS hidden_at,d.updated_at,
       encode(r.metadata_uri,'hex') AS metadata_uri_hex
  FROM artsoul_private.active_ordinary_registrations r
  LEFT JOIN LATERAL (
       SELECT v.hidden,v.reason,v.actor_wallet,v.updated_at FROM artsoul_private.ordinary_visibility_decisions v
        WHERE (v.chain_id,v.core_address,v.artwork_id)=(r.chain_id,r.core_address,r.artwork_id)
        ORDER BY v.updated_at DESC LIMIT 1
  ) d ON true;
REVOKE ALL ON public.ordinary_catalog_visibility FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_visibility TO service_role;

CREATE VIEW public.ordinary_catalog_receipts WITH (security_barrier = true) AS
SELECT r.chain_id,r.core_address,r.nft_address,r.artwork_id,r.creator,
       r.block_number,r.log_index,r.transaction_hash,
       sale.auction_id,sale.token_id,sale.price_wei,sale.first_collector,
       sale.transaction_hash AS sale_hash,sale.block_number AS sale_block,sale.log_index AS sale_log,
       sale.mint_log,sale.mint_time,
       a.open_hash,a.open_block,a.open_log,a.open_time,a.start_wei,a.duration_seconds,a.close_log,a.payment_deadline,
       encode(r.metadata_uri,'hex') AS metadata_uri_hex,m.title AS catalog_title
  FROM artsoul_private.active_ordinary_registrations r
  LEFT JOIN (
       SELECT s.*,t.log_index AS mint_log,t.block_time AS mint_time
       FROM artsoul_private.ordinary_settlements s JOIN artsoul_private.ordinary_nft_transfers t
         ON (t.chain_id,t.core_address,t.token_id,t.block_number,t.block_hash,t.transaction_hash)=
            (s.chain_id,s.core_address,s.token_id,s.block_number,s.block_hash,s.transaction_hash)
        AND t.log_index<s.log_index AND t.to_wallet=s.first_collector
        AND t.from_wallet='0x0000000000000000000000000000000000000000'
       JOIN artsoul_private.ordinary_nft_ranges n
         ON (n.chain_id,n.core_address,n.through_block)=(t.chain_id,t.core_address,t.through_block)
        AND t.block_number BETWEEN n.from_block AND n.through_block
        AND (t.block_number<>n.through_block OR t.block_hash=n.through_hash)
  ) sale ON (sale.chain_id,sale.core_address,sale.artwork_id,sale.creator)=
            (r.chain_id,r.core_address,r.artwork_id,r.creator)
        AND (r.block_number,r.log_index)<(sale.block_number,sale.mint_log)
  LEFT JOIN artsoul_private.ordinary_paid_auction_receipts a
    ON (a.chain_id,a.core_address,a.auction_id,a.artwork_id)=(r.chain_id,r.core_address,sale.auction_id,r.artwork_id)
   AND NOT sale.runner_up_accepted AND a.close_hash=sale.transaction_hash AND a.close_block=sale.block_number
   AND a.close_block_hash=sale.block_hash AND a.winner=sale.first_collector AND a.start_wei<=sale.price_wei
   AND (a.open_block,a.open_log)>(r.block_number,r.log_index)
   AND (a.open_block,a.open_log)<(sale.block_number,a.close_log)
   AND a.close_log<sale.mint_log AND a.open_time<sale.mint_time AND a.payment_deadline>sale.mint_time
  LEFT JOIN public.artwork_search_metadata m
    ON m.chain_id=r.chain_id AND m.artwork_id=r.artwork_id AND m.source_transaction_hash=r.transaction_hash
   AND convert_to(m.metadata_uri,'UTF8')=r.metadata_uri AND m.metadata_status='ready'
 WHERE NOT r.archive_hold AND NOT COALESCE((
       SELECT v.hidden FROM artsoul_private.ordinary_visibility_decisions v
        WHERE (v.chain_id,v.core_address,v.artwork_id)=(r.chain_id,r.core_address,r.artwork_id)
        ORDER BY v.updated_at DESC LIMIT 1
 ),false);
REVOKE ALL ON public.ordinary_catalog_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_catalog_receipts TO service_role;

-- Previously deployed receipt readers must also honor new takedowns. Keep
-- their prior column contract and their existing conservative legacy hide.
CREATE OR REPLACE VIEW public.ordinary_artwork_receipts WITH (security_barrier = true) AS
SELECT w.chain_id,w.core_address,w.nft_address,w.artwork_id,w.creator,w.block_number,w.log_index,
       w.transaction_hash,w.auction_id,w.token_id,w.price_wei,w.first_collector,w.sale_hash,
       w.sale_block,w.sale_log,w.mint_log,w.mint_time
  FROM public.ordinary_catalog_receipts w
 WHERE NOT EXISTS (SELECT 1 FROM public.artwork_moderation_visibility v
                    WHERE v.chain_id=w.chain_id AND v.artwork_id=w.artwork_id AND v.hidden);
REVOKE ALL ON public.ordinary_artwork_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ordinary_artwork_receipts TO service_role;

CREATE FUNCTION public.review_ordinary_visibility(
    p_chain_id integer,p_core_address text,p_nft_address text,p_artwork_id numeric,p_hidden boolean,
    p_reason text,p_actor_wallet text,p_expected_updated_at timestamptz
) RETURNS SETOF public.ordinary_catalog_visibility
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE previous public.ordinary_catalog_visibility%ROWTYPE;
BEGIN
    IF p_hidden IS NULL OR char_length(btrim(COALESCE(p_reason,''))) NOT BETWEEN 1 AND 500 THEN
        RAISE EXCEPTION 'INVALID_VISIBILITY_REQUEST' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM public.artsoul_staff_roles s WHERE s.wallet_address=p_actor_wallet
        AND s.active AND s.role IN ('admin','moderator','team') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
    -- Lock the canonical registration even for the first decision.
    PERFORM 1 FROM artsoul_private.ordinary_registrations r
     WHERE (r.chain_id,r.core_address,r.artwork_id)=(p_chain_id,p_core_address,p_artwork_id) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ARTWORK_NOT_FOUND'; END IF;
    SELECT * INTO previous FROM public.ordinary_catalog_visibility v
     WHERE (v.chain_id,v.core_address,v.nft_address,v.artwork_id)=(p_chain_id,p_core_address,p_nft_address,p_artwork_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'ARTWORK_NOT_FOUND'; END IF;
    IF previous.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'VISIBILITY_REVIEW_CONFLICT'; END IF;
    IF previous.archive_hold AND NOT p_hidden THEN RAISE EXCEPTION 'ARTWORK_ARCHIVE_REVIEW_REQUIRED'; END IF;
    IF previous.hidden=p_hidden THEN RAISE EXCEPTION 'VISIBILITY_ALREADY_SET'; END IF;
    INSERT INTO artsoul_private.ordinary_visibility_decisions
        (chain_id,core_address,artwork_id,hidden,reason,actor_wallet,updated_at)
    VALUES (p_chain_id,p_core_address,previous.artwork_id,p_hidden,btrim(p_reason),p_actor_wallet,
        greatest(clock_timestamp(),previous.updated_at+interval '1 microsecond'));
    RETURN QUERY SELECT v.* FROM public.ordinary_catalog_visibility v
     WHERE (v.chain_id,v.core_address,v.nft_address,v.artwork_id)=(p_chain_id,p_core_address,p_nft_address,p_artwork_id);
END;
$$;
REVOKE ALL ON FUNCTION public.review_ordinary_visibility(integer,text,text,numeric,boolean,text,text,timestamptz)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_ordinary_visibility(integer,text,text,numeric,boolean,text,text,timestamptz) TO service_role;
COMMIT;
