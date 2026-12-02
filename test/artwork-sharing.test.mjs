import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { artworkShareDetails, artworkShareIntent } from '../src/features/artwork/artwork-sharing.js';
import { createArtworkPreviewHandler, renderArtworkPreview } from '../src/api/artwork-share-preview.js';
const artwork = {id:'v41:84532:34', title:'A quiet sea', creator_name:'Artist',
    creator:'0x'+'1'.repeat(40), media_type:'image', image:'https://ipfs.io/ipfs/'+'b'+'a'.repeat(30)+'/image.png',
    status:'auction', auction_end_time:'2099-01-01T00:00:00Z', start_price:'0.001', current_bid:'0', minted:false};
const response = () => ({code:0,headers:{},body:'',setHeader(k,v){this.headers[k]=v;},
    status(code){this.code=code;return this;},end(body=''){this.body=body;return this;}});

test('share draft has canonical work identity, creator and testnet auction context', () => {
    const value=artworkShareDetails(artwork);
    assert.equal(value.url,'https://artsoulprotocol.com/artwork/34');
    assert.match(value.draft,/A quiet sea.*by Artist/);
    assert.match(value.context,/Live art auction.*Starting price: 0.001 test ETH.*Base Sepolia testnet/);
    assert.doesNotMatch(value.draft,/NFT/,'a registered work is not minted yet');
    const intent=new URL(artworkShareIntent(artwork));
    assert.equal(intent.origin,'https://x.com');
    assert.equal(intent.searchParams.get('url'),value.url);
    assert.equal(intent.searchParams.get('text'),value.draft);
    assert.equal(new URL(intent.searchParams.get('url')).search,'','no action, wallet, session or tracking query is shared');
});

test('prices and lifecycle labels do not imply that an expired auction is still live', () => {
    assert.match(artworkShareDetails({...artwork,current_bid:'0.000000000000000001'}).context,/Current bid: 0.000000000000000001 test ETH/);
    assert.doesNotMatch(artworkShareDetails({...artwork,auction_end_time:'2020-01-01'}).context,/Live|Starting price/);
    assert.doesNotMatch(artworkShareDetails({...artwork,auction_end_time:null}).context,/Live/);
    assert.match(artworkShareDetails({...artwork,minted:true,canonical_floor:'0.011'}).context,/Art NFT.*Floor: 0.011/);
    assert.match(artworkShareDetails({...artwork,minted:true,status:'for_sale',sale_price:'0.02'}).context,/NFT for sale.*Price: 0.02/);
    assert.doesNotMatch(artworkShareDetails({...artwork,status:'settlement_pending'}).context,/NFT|Starting price/);
    assert.doesNotMatch(artworkShareDetails({...artwork,start_price:'NaN'}).draft,/NaN/);
});

test('legacy artwork identity stays explicit and invalid or hidden works cannot be shared', () => {
    assert.equal(artworkShareDetails({...artwork,id:'v41:11155111:34'}).url,
        'https://artsoulprotocol.com/artwork?id=v41%3A11155111%3A34');
    for(const id of ['pending:34','v41:8453:34','v41:84532:0','v41:84532:34?action=donate']) {
        assert.equal(artworkShareIntent({...artwork,id}), '');
    }
    assert.equal(artworkShareIntent({...artwork,moderation_hidden:true}), '');
});

test('long Unicode titles and creator names leave room for a standard post and URL', () => {
    const value=artworkShareDetails({...artwork,title:'界'.repeat(200),creator_name:'界'.repeat(100),
        current_bid:'12345678901234567890.123456789012345678'});
    const conservativeWeight=Array.from(value.draft).reduce((sum,c)=>sum+(c.codePointAt(0)>127?2:1),0);
    assert.ok(conservativeWeight+24<=280,String(conservativeWeight));
    assert.match(value.draft,/Base Sepolia testnet/);
});

test('crawler HTML exposes the actual work image and escapes every user-controlled field', () => {
    const html=renderArtworkPreview({...artwork,title:'"><script>alert(1)</script>',creator_name:'A & B'});
    assert.match(html,/name="twitter:card" content="summary_large_image"/);
    assert.ok(html.includes(`name="twitter:image" content="${artwork.image}"`));
    assert.doesNotMatch(html,/<script>|artsoul-social-preview/);
    assert.match(html,/&lt;script&gt;/);
    assert.match(html,/A &amp; B/);
    const unsafe=renderArtworkPreview({...artwork,image:'https://127.0.0.1/private'});
    assert.doesNotMatch(unsafe,/127\.0\.0\.1/);
    assert.match(unsafe,/artsoul-social-preview-v2\.png/);
    const audio=renderArtworkPreview({...artwork,media_type:'audio',image:null,media_url:'https://example.com/music.mp3'});
    assert.match(audio,
        /twitter:image:alt" content="ArtSoul wordmark beside a cyan and violet glass sculpture on a dark background\."/,'missing audio cover is identified as the site image');
    for(const tag of ['property="og:image"','name="twitter:image"']) {
        assert.ok(audio.includes(`${tag} content="https://artsoulprotocol.com/artsoul-social-preview-v2.png"`));
    }
    assert.doesNotMatch(audio,/default-avatar\.png|music\.mp3/);
    assert.match(audio,/property="og:image:width" content="1730"/);
    assert.match(audio,/property="og:image:height" content="909"/);
    assert.match(audio,/property="og:image:type" content="image\/png"/);
    const poster=renderArtworkPreview({...artwork,media_type:'video',image:null,poster_url:artwork.image});
    assert.ok(poster.includes(`property="og:image" content="${artwork.image}"`));
    assert.doesNotMatch(poster,/artsoul-social-preview/,'an artwork poster stays ahead of the shared fallback');
    assert.doesNotMatch(poster,/og:image:width|og:image:height|og:image:type/,'fallback dimensions and MIME type do not describe an individual artwork');
});

test('preview always reads a guest projection without caller cookies or extra query filters', async () => {
    let seen;
    const handler=createArtworkPreviewHandler(async(req,res)=>{
        seen=req;res.status(200).json({success:true,data:[artwork]});
    });
    const res=response();
    await handler({method:'GET',query:{id:'34',action:'report',wallet:'secret'},headers:{cookie:'staff-session',host:'attacker.test'}},res);
    assert.equal(res.code,200);
    assert.deepEqual(seen,{method:'GET',query:{id:'34'},headers:{}});
    assert.equal(res.headers['Cache-Control'],'private, no-store');
    assert.doesNotMatch(res.body,/attacker|secret|staff-session/);
});

test('preview refuses missing, hidden, mismatched, malformed and failed lookups', async () => {
    const qualified = response();
    await createArtworkPreviewHandler(() => assert.fail('Scoped links cannot use the legacy preview'))(
        {method:'GET', query:{id:'34',core_address:'0x'+'ab'.repeat(20)}}, qualified);
    assert.equal(qualified.code,404);
    for(const data of [[],[{...artwork,moderation_hidden:true}],[{...artwork,id:'v41:84532:35'}]]) {
        const res=response();
        await createArtworkPreviewHandler(async(req,res)=>res.status(200).json({success:true,data}))({method:'GET',query:{id:'34'}},res);
        assert.equal(res.code,404);assert.equal(res.body,'');
    }
    let reads=0;
    const handler=createArtworkPreviewHandler(async(req,res)=>{reads++;res.status(500).json({success:false});});
    for(const id of [['34','35'],'../34','0','v41:8453:34']) {
        const res=response();await handler({method:'GET',query:{id}},res);assert.equal(res.code,404);
    }
    const post=response();await handler({method:'POST',query:{id:'34'}},post);assert.equal(post.code,405);
    assert.equal(reads,0);
    const failed=response();await handler({method:'GET',query:{id:'34'}},failed);assert.equal(failed.code,503);
});

test('HEAD resolves the same public identity and sends no HTML body', async () => {
    const res=response();
    await createArtworkPreviewHandler(async(req,res)=>res.status(200).json({success:true,data:[artwork]}))({method:'HEAD',query:{id:'34'}},res);
    assert.equal(res.code,200);assert.equal(res.body,'');
});

const issuer = {core_address:'0x'+'ab'.repeat(20), nft_address:'0x'+'cd'.repeat(20)};
const registered = {...artwork, ...issuer, chain_id:84532, artwork_id:'34', moderation_hidden:false,
    transaction_hash:'0x'+'ab'.repeat(32), block_number:71, registration_log_index:0,
    title:'Pilot edition', image:artwork.image.replace('image.png','pilot.png')};

test('links and guest crawler metadata preserve the issuing pair for two works numbered 34', async () => {
    const calls = [];
    const handler = createArtworkPreviewHandler(async(req,res) => {
        calls.push(req);
        const row = req.query.core_address === issuer.core_address ? registered : artwork;
        res.status(200).json({success:true,data:[row],suppressed_artwork_ids:[]});
    });
    const bare = response(), qualified = response();
    await handler({method:'GET',query:{id:'34'}},bare);
    await handler({method:'GET',query:{id:'34', ...issuer, core_address:'0x'+'AB'.repeat(20), action:'edit'},headers:{cookie:'staff'}},qualified);
    assert.deepEqual(calls, [
        {method:'GET',query:{id:'34'},headers:{}},
        {method:'GET',query:{chain_id:'84532',artwork_id:'34',...issuer},headers:{}}
    ]);
    assert.equal(bare.code,200);
    assert.match(bare.body,/A quiet sea/);
    assert.doesNotMatch(bare.body,/Pilot edition|core_address/);
    assert.equal(qualified.code,200);
    assert.match(qualified.body,/Pilot edition/);
    assert.doesNotMatch(qualified.body,/A quiet sea|Live art auction|0\.001 test ETH/);
    assert.ok(qualified.body.includes(`name="twitter:image" content="${registered.image}"`));
    const url = `https://artsoulprotocol.com/artwork/34?${new URLSearchParams(issuer)}`;
    const escaped = url.replace('&','&amp;');
    assert.ok(qualified.body.includes(`rel="canonical" href="${escaped}"`));
    assert.ok(qualified.body.includes(`property="og:url" content="${escaped}"`));
    assert.ok(qualified.body.includes('name="robots" content="noindex,follow"'));
    assert.equal(new URL(artworkShareIntent(registered)).searchParams.get('url'), url);
});

test('qualified previews fail closed on conflicting identity, receipt, scope or guest visibility', async () => {
    for (const change of [{core_address:issuer.nft_address}, {nft_address:undefined}, {artwork_id:'35'}, {chain_id:'84532'},
        {transaction_hash:'invalid'}, {block_number:0}, {registration_log_index:-1},
        {moderation_hidden:true}, {moderation_hidden:undefined}]) {
        const row = {...registered,...change};
        const res = response();
        await createArtworkPreviewHandler(async(req,res) => res.status(200).json({success:true,data:[row],suppressed_artwork_ids:[]}))
            ({method:'GET',query:{id:'34',...issuer}},res);
        assert.equal(res.code,404);
        assert.equal(res.body,'');
        assert.equal(artworkShareIntent(row),'');
    }
    for (const [status, data, suppressed, expected] of [[200,[artwork],[],404],
        [200,[registered], [registered.id],404], [200,[registered],undefined,404], [200,[registered,artwork],[],404],
        [200,[{...registered,nft_address:'0x'+'23'.repeat(20)}],[],404], [404,[],[],404], [503,[],[],503]]) {
        let calls = 0;
        const res = response();
        await createArtworkPreviewHandler(async(req,res) => {
            calls++;
            res.status(status).json({success:status === 200,data,suppressed_artwork_ids:suppressed});
        })({method:'HEAD',query:{id:'34',...issuer}},res);
        assert.equal(res.code,expected);
        assert.equal(res.body,'');
        assert.equal(calls,1);
    }
    for (const override of [{id:'v41:11155111:34'}, {nft_address:issuer.core_address}, {core_address:['duplicate']},
        {chain_id:'8453'}, {artwork_id:'35'}, {id:String(2n ** 256n)}, {core_address:'0x'+'0'.repeat(40)}]) {
        const res = response();
        await createArtworkPreviewHandler(() => assert.fail('Invalid scope must not issue a lookup'))
            ({method:'GET',query:{id:'34',...issuer,...override}},res);
        assert.equal(res.code,404);
    }
});

test('crawler routing precedes normal artwork routing without changing human entry points', () => {
    const {rewrites,redirects}=JSON.parse(fs.readFileSync('vercel.json','utf8'));
    const bots=rewrites.filter(route=>route.destination.startsWith('/api/artwork-preview'));
    assert.equal(bots.length,1);
    const legacy=redirects.find(route=>route.source==='/artwork');
    assert.equal(legacy.destination,'/artwork/:artworkId');
    assert.equal(legacy.permanent,false);
    const idRule=legacy.has.find(rule=>rule.type==='query');
    assert.equal(idRule.key,'id');
    const idPattern=new RegExp('^'+idRule.value+'$');
    for(const id of ['34','v41:84532:34','v41:11155111:34']) assert.equal(id.match(idPattern).groups.artworkId,id);
    for(const id of ['../34','https://example.com','v41:8453:34']) assert.equal(idPattern.test(id),false);
    for(const route of [...bots,legacy]) {
        const condition=route.has[0];
        assert.equal(condition.key,'user-agent');
        const re=new RegExp(condition.value);
        assert.ok(re.test('Twitterbot/1.0'));
        assert.ok(!re.test('Mozilla/5.0 AppleWebKit/605.1.15 Safari/604.1'));
    }
    assert.ok(rewrites.indexOf(bots[0])<rewrites.findIndex(route=>route.destination==='/artwork?id=:id'));
});
