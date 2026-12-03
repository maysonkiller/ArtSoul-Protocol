-- Disposable PostgreSQL only. Exercise a token outside the first-work verifier.
BEGIN;
DO $$
DECLARE
    c text := '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2';
    n text := '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c';
    zero_address text := '0x'||repeat('0',40);
    creator text := '0x'||repeat('1',40);
    buyer text := '0x'||repeat('2',40);
    receiver text := '0x'||repeat('3',40);
    hash text := '0x'||repeat('a',64);
    reg_tx text := '0x'||repeat('b',64);
    mint_tx text := '0x'||repeat('c',64);
    gift_tx text := '0x'||repeat('d',64);
    resale_tx text := '0x'||repeat('e',64);
    result public.ordinary_catalog_token_receipts%ROWTYPE;
    past public.ordinary_catalog_token_asof%ROWTYPE;
BEGIN
    INSERT INTO artsoul_private.ordinary_issuers VALUES(84532,c,n,
        '0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e',
        '0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac');
    INSERT INTO artsoul_private.ordinary_registrations VALUES(84532,c,2,creator,convert_to('ipfs://art','UTF8'),reg_tx,700,hash,1);
    INSERT INTO artsoul_private.ordinary_registration_ranges VALUES(84532,c,700,hash,700,hash,705,hash,0,2);
    INSERT INTO artsoul_private.ordinary_nft_ranges VALUES(84532,c,700,hash,700,hash,705,hash,0,1,3,1);
    INSERT INTO artsoul_private.ordinary_settlements VALUES(84532,c,3,2,7,1000,creator,buyer,false,mint_tx,701,hash,3);
    INSERT INTO artsoul_private.ordinary_nft_transfers VALUES
        (84532,c,705,701,hash,mint_tx,0,2,now(),7,zero_address,buyer),
        (84532,c,705,702,hash,gift_tx,0,1,now(),7,buyer,receiver),
        (84532,c,705,703,hash,resale_tx,0,4,now(),7,receiver,creator);
    INSERT INTO artsoul_private.ordinary_resale_purchases VALUES
        (84532,c,7,1,2,2000,receiver,creator,creator,buyer,buyer,receiver,1850,110,20,20,resale_tx,703,hash,3);
    SELECT * INTO STRICT result FROM public.ordinary_catalog_token_receipts;
    IF result.token_owner IS NOT NULL OR result.token_movements<>'[]'::jsonb OR NOT result.token_moved
        THEN RAISE EXCEPTION 'unattested owner or history was published'; END IF;
    INSERT INTO artsoul_private.ordinary_worker_status VALUES(84532,c,statement_timestamp(),statement_timestamp(),705,hash);
    SELECT * INTO STRICT result FROM public.ordinary_catalog_token_receipts;
    IF result.token_owner IS DISTINCT FROM creator OR result.token_through_block IS DISTINCT FROM 705 OR
       result.token_last_log<>4 OR result.history_block IS NOT NULL OR jsonb_array_length(result.token_movements)<>2 OR
       result.token_movements->0->>'transaction_hash'<>gift_tx OR result.token_movements->0->>'resale_wei' IS NOT NULL OR
       result.token_movements->1->>'transaction_hash'<>resale_tx OR result.token_movements->1->>'resale_wei' IS DISTINCT FROM '2000'
        THEN RAISE EXCEPTION 'unexpected token owner, transfer, resale or lifecycle proof'; END IF;
    INSERT INTO artsoul_private.ordinary_nft_ranges VALUES(84532,c,700,hash,706,hash,708,hash,1,1,1,0);
    INSERT INTO artsoul_private.ordinary_nft_transfers VALUES(84532,c,708,706,hash,'0x'||repeat('f',64),0,1,now(),7,creator,receiver);
    SELECT * INTO STRICT past FROM public.ordinary_catalog_token_asof;
    IF NOT past.transfer_pending OR past.token_through_block IS DISTINCT FROM 705 OR
       jsonb_array_length(past.token_movements)<>2 OR past.token_owner IS DISTINCT FROM creator THEN
       RAISE EXCEPTION 'verified past events were lost or newer events mixed into the old checkpoint'; END IF;
    SELECT * INTO STRICT result FROM public.ordinary_catalog_token_receipts;
    IF result.token_owner IS NOT NULL OR result.history_block IS NOT NULL OR result.sale_hash IS DISTINCT FROM mint_tx
       THEN RAISE EXCEPTION 'old reader can publish stale ownership'; END IF;
    INSERT INTO artsoul_private.ordinary_registration_ranges VALUES(84532,c,700,hash,706,hash,708,hash,2,2);
    UPDATE artsoul_private.ordinary_worker_status SET through_block=708, checked_at=statement_timestamp(), observed_at=statement_timestamp();
    SELECT * INTO STRICT past FROM public.ordinary_catalog_token_asof;
    IF past.transfer_pending OR past.token_owner IS DISTINCT FROM receiver OR jsonb_array_length(past.token_movements)<>3
       THEN RAISE EXCEPTION 'new common checkpoint did not recover'; END IF;
    UPDATE artsoul_private.ordinary_worker_status SET observed_at=statement_timestamp()-interval '121 seconds';
    SELECT * INTO STRICT result FROM public.ordinary_catalog_token_receipts;
    IF result.token_owner IS NOT NULL OR result.sale_hash IS DISTINCT FROM mint_tx OR result.token_movements<>'[]'::jsonb
        THEN RAISE EXCEPTION 'stale coverage must retain only historical receipts'; END IF;
    INSERT INTO public.artwork_moderation_visibility(chain_id,artwork_id,hidden,hidden_at) VALUES (84532,2,true,now());
    IF EXISTS (SELECT FROM public.ordinary_catalog_token_receipts) THEN RAISE EXCEPTION 'hidden history was published'; END IF;
END $$;
ROLLBACK;
