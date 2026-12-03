-- Disposable rows verify the public join, visibility, and expiry.
BEGIN;
DO $$
DECLARE
    c text := '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2';
    n text := '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c';
    creator text := '0x'||repeat('5',40);
    collector text := '0x'||repeat('7',40);
    registration text := '0xe6e6f19235b714814c40bb1ab20aebd4ff2408f17c9e8bc4f15e1e7ee391eacf';
    opening text := '0x9c13f650612551c6a13d0be018ce0cdc44036ba43de0e36e7a8b74f29e45d42d';
    sale text := '0x07cd8c340164096abdf14f3762e0835254023b794ed7e5e2adfd567cf9864dfa';
    bid text := '0xe486f15933f6892b415e4d5c93d174c459f85268e8ee2a56059dbe2e4aee9b89';
    h text := '0x'||repeat('a',64);
    parent text := '0x'||repeat('b',64);
    sale_block bigint := 64039544;
    price bigint := 1000000000000000;
    projected public.ordinary_catalog_history_receipts%ROWTYPE;
BEGIN
    INSERT INTO artsoul_private.ordinary_issuers VALUES(84532,c,n,
        '0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e',
        '0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac');
    INSERT INTO artsoul_private.ordinary_registrations VALUES(84532,c,1,creator,convert_to('ipfs://art','UTF8'),registration,100,h,0);
    INSERT INTO artsoul_private.ordinary_registration_ranges VALUES(84532,c,100,parent,100,parent,100,h,0,1);
    INSERT INTO artsoul_private.ordinary_settlements VALUES(84532,c,1,1,1,price,creator,collector,false,sale,sale_block,h,4);
    INSERT INTO artsoul_private.ordinary_nft_ranges VALUES(84532,c,sale_block,parent,sale_block,parent,sale_block,h,0,1,1,0);
    INSERT INTO artsoul_private.ordinary_nft_transfers VALUES(84532,c,sale_block,sale_block,h,sale,0,3,now(),1,'0x'||repeat('0',40),collector);
    INSERT INTO artsoul_private.ordinary_paid_auction_receipts VALUES(84532,c,1,1,opening,101,parent,0,
        now()-interval '1 day',price,86400,sale,sale_block,h,2,collector,now()+interval '1 day');
    INSERT INTO artsoul_private.first_work_history_checkpoint VALUES(84532,c,1,sale_block+1,h,now(),now(),true,
        bid,64030831,1,2,now()-interval '1 hour',now()-interval '45 minutes');
    SELECT * INTO STRICT projected FROM public.ordinary_catalog_history_receipts;
    IF projected.history_block IS DISTINCT FROM sale_block+1 OR projected.bid_hash IS DISTINCT FROM bid THEN
        RAISE EXCEPTION 'Verified scoped history is missing'; END IF;
    UPDATE artsoul_private.first_work_history_checkpoint SET checked_at=now()-interval '11 minutes';
    SELECT * INTO STRICT projected FROM public.ordinary_catalog_history_receipts;
    IF projected.history_block IS NOT NULL OR projected.bid_hash IS DISTINCT FROM bid THEN
        RAISE EXCEPTION 'Expired ownership or missing bid'; END IF;
    UPDATE artsoul_private.first_work_history_checkpoint SET checked_at=now(),complete=false;
    IF EXISTS (SELECT FROM public.ordinary_catalog_history_receipts WHERE history_block IS NOT NULL) THEN
        RAISE EXCEPTION 'Incomplete history reported as current'; END IF;
    UPDATE artsoul_private.first_work_history_checkpoint SET complete=true;
    INSERT INTO artsoul_private.ordinary_nft_ranges VALUES(84532,c,sale_block,parent,sale_block+1,h,sale_block+2,h,1,1,1,0);
    INSERT INTO artsoul_private.ordinary_nft_transfers VALUES(84532,c,sale_block+2,sale_block+2,h,'0x'||repeat('c',64),0,1,now(),1,collector,creator);
    SELECT * INTO STRICT projected FROM public.ordinary_catalog_history_receipts;
    IF projected.history_block IS NOT NULL OR projected.bid_hash IS DISTINCT FROM bid OR projected.sale_hash IS DISTINCT FROM sale THEN
        RAISE EXCEPTION 'later transfer failed to invalidate cached complete history or suppressed immutable receipts'; END IF;
    INSERT INTO public.artwork_moderation_visibility(chain_id,artwork_id,hidden,hidden_at) VALUES(84532,1,true,now());
    IF EXISTS (SELECT FROM public.ordinary_catalog_history_receipts) THEN RAISE EXCEPTION 'Hidden history exposed'; END IF;
END; $$;
ROLLBACK;
