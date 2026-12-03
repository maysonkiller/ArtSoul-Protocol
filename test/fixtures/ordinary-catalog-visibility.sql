-- Loaded only inside the disposable PostgreSQL grants rehearsal.
BEGIN;
DO $$
DECLARE
    c text := '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2';
    n text := '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c';
    old_core text := '0x'||repeat('1',40);
    staff text := '0x'||repeat('2',40);
    old_tx text := '0x'||repeat('3',64);
    new_tx text := '0x'||repeat('4',64);
    block_hash text := '0x'||repeat('5',64);
    previous_hash text := '0x'||repeat('6',64);
    rev timestamptz;
    result public.ordinary_catalog_receipts%ROWTYPE;
BEGIN
    INSERT INTO artsoul_private.ordinary_issuers VALUES(84532,c,n,
        '0x4d18f0243cff1ef906a07a3517949045c6fe3a9e8b584e60bcbe7ad021bef54e',
        '0xcbff8b3bb46c10d150d5812846d5d8c990c0156215d5978b44e238a86d141bac');
    INSERT INTO artsoul_private.ordinary_registrations VALUES(84532,c,1,staff,convert_to('ipfs://new','UTF8'),new_tx,700,block_hash,5);
    IF EXISTS (SELECT FROM public.ordinary_catalog_receipts) THEN RAISE EXCEPTION 'standalone registration leaked'; END IF;
    INSERT INTO artsoul_private.ordinary_registration_ranges VALUES(84532,c,700,previous_hash,700,previous_hash,700,block_hash,0,1);
    SELECT * INTO STRICT result FROM public.ordinary_catalog_receipts;
    IF result.metadata_uri_hex<>encode(convert_to('ipfs://new','UTF8'),'hex') OR result.catalog_title IS NOT NULL
        OR result.token_id IS NOT NULL THEN RAISE EXCEPTION 'unexpected registration metadata or invented mint'; END IF;

    INSERT INTO public.artwork_moderation_visibility(chain_id,artwork_id,hidden,hidden_at) VALUES (84532,1,true,now());
    IF EXISTS (SELECT FROM public.ordinary_catalog_receipts) THEN RAISE EXCEPTION 'ambiguous hide leaked'; END IF;
    INSERT INTO public.v41_artworks(chain_id,artwork_id,creator,metadata_uri,transaction_hash,block_number,log_index,last_updated_block,indexed_at)
        VALUES(84532,1,staff,'ipfs://old',old_tx,500,0,500,now()-interval '2 hours');
    UPDATE public.artwork_search_metadata SET title='Old title',metadata_status='ready' WHERE chain_id=84532 AND artwork_id=1;
    IF EXISTS (SELECT FROM public.ordinary_catalog_receipts) THEN RAISE EXCEPTION 'unsigned old identity removed hold'; END IF;
    INSERT INTO public.contract_events(chain_id,artwork_id,event_name,block_number,transaction_hash,log_index,
        event_data,contract_address,indexed_at) VALUES(84532,1,'ArtworkRegistered',500,old_tx,0,
        jsonb_build_object('artworkId','1','creator',staff,'metadataURI','ipfs://old'),old_core,now()-interval '1 hour');
    SELECT * INTO STRICT result FROM public.ordinary_catalog_receipts;
    IF result.catalog_title IS NOT NULL OR result.transaction_hash<>new_tx THEN RAISE EXCEPTION 'legacy metadata was imported'; END IF;
    IF EXISTS (SELECT FROM public.ordinary_artwork_receipts) THEN RAISE EXCEPTION 'compatibility view changed'; END IF;

    INSERT INTO public.artsoul_staff_roles(wallet_address,role,active) VALUES(staff,'team',true);
    BEGIN
        PERFORM public.review_ordinary_visibility(84532,old_core,n,1,true,'fixture',staff,null);
        RAISE EXCEPTION 'wrong issuer accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ARTWORK_NOT_FOUND' THEN RAISE; END IF; END;
    BEGIN
        PERFORM public.review_ordinary_visibility(84532,c,n,1,true,'fixture',old_core,null);
        RAISE EXCEPTION 'missing staff accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ADMIN_REQUIRED' THEN RAISE; END IF; END;
    SELECT updated_at INTO STRICT rev FROM public.review_ordinary_visibility(84532,c,n,1,true,'fixture',staff,null);
    IF EXISTS (SELECT FROM public.ordinary_catalog_receipts) THEN RAISE EXCEPTION 'hidden active artwork leaked'; END IF;
    UPDATE public.artwork_moderation_visibility SET hidden=false WHERE chain_id=84532 AND artwork_id=1;
    IF EXISTS (SELECT FROM public.ordinary_artwork_receipts) OR EXISTS (SELECT FROM public.ordinary_artwork_auction_receipts)
        THEN RAISE EXCEPTION 'an earlier preview still exposes a hidden registration'; END IF;
    UPDATE public.artwork_moderation_visibility SET hidden=true WHERE chain_id=84532 AND artwork_id=1;
    BEGIN
        PERFORM public.review_ordinary_visibility(84532,c,n,1,false,'outdated request',staff,null);
        RAISE EXCEPTION 'stale revision accepted';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'VISIBILITY_REVIEW_CONFLICT' THEN RAISE; END IF; END;
    PERFORM public.review_ordinary_visibility(84532,c,n,1,false,'fixture reviewed',staff,rev);
    IF (SELECT count(*) FROM public.ordinary_catalog_receipts)<>1
        OR (SELECT count(*) FROM artsoul_private.ordinary_visibility_decisions)<>2
        OR NOT (SELECT hidden FROM public.artwork_moderation_visibility WHERE chain_id=84532 AND artwork_id=1)
        THEN RAISE EXCEPTION 'separate active restore or permanent archive hide was lost'; END IF;
    -- If an archived work uses the same content, a minted copy cannot bypass a content hold.
    UPDATE public.v41_artworks SET metadata_uri='ipfs://new' WHERE chain_id=84532 AND artwork_id=1;
    IF EXISTS (SELECT FROM public.ordinary_catalog_receipts) THEN RAISE EXCEPTION 'same hidden metadata leaked'; END IF;
END;
$$;
ROLLBACK;
