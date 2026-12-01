const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const test=require('node:test');
const source=fs.readFileSync('src/api/routes/public/artworks.js','utf8').replace(/^import[^\n]*\n/gm,'').replace('export default async function handler','this.handler = async function handler').replace(/^export (?!default)/gm,'');
const A='0x'+'a1'.repeat(20), B='0x'+'b2'.repeat(20), OWNER='0x'+'c3'.repeat(20), NEXT='0x'+'d4'.repeat(20);
function work(id,creator=A,chain=84532,block=Number(id)) {return {chain_id:chain,artwork_id:String(id),creator,metadata_uri:`https://fixture.invalid/${chain}/${id}.json`,minted:false,token_id:'',active_auction_id:'',canonical_floor:'0',block_number:block,last_updated_block:block,log_index:0,transaction_hash:'0x'+String(id).padStart(64,'0'),indexed_at:'2026-01-01T00:00:00Z'};}
function fixture(works,{tables={},hidden=[],providerCap=1000,failTable,wrongRange=false}={}) {
 const calls=[],metadata=[],hiddenIds=new Set(hidden), tableData={v41_artworks:works,...tables};
 function cmp(a,b,key){if(['chain_id','artwork_id','auction_id','token_id','last_updated_block','block_number','log_index'].includes(key)){const x=BigInt(a[key]||0),y=BigInt(b[key]||0);return x<y?-1:x>y?1:0;}return String(a[key]||'').localeCompare(String(b[key]||''));}
 async function rest(path,opts={}) {calls.push(path);const [table,raw]=path.split('?'),q=new URLSearchParams(raw);
   if(table===failTable)throw Error('fixture outage');
   let rows=table==='artwork_moderation_visibility'?works.filter(r=>hiddenIds.has(`${r.chain_id}:${r.artwork_id}`)).map(r=>({chain_id:r.chain_id,artwork_id:r.artwork_id,hidden:true})):tableData[table]||[];
   rows=rows.filter(row=>['chain_id','artwork_id','token_id','creator','wallet_address'].every(key=>{const f=q.get(key);if(!f)return true;if(f.startsWith('eq.'))return String(row[key])===f.slice(3);if(f.startsWith('ilike.'))return String(row[key]).toLowerCase()===f.slice(6);if(f.startsWith('in.('))return f.slice(4,-1).split(',').includes(String(row[key]));throw Error('Unsupported filter '+f);}));
   if(q.has('or')) {const m=/^\(last_updated_block\.lt\.(\d+),and\(last_updated_block\.eq\.\1,chain_id\.gt\.(\d+)\),and\(last_updated_block\.eq\.\1,chain_id\.eq\.\2,artwork_id\.gt\.(\d+)\)\)$/.exec(q.get('or'));assert.ok(m,q.get('or'));const [,block,chain,id]=m;rows=rows.filter(r=>Number(r.last_updated_block)<Number(block)||(Number(r.last_updated_block)===Number(block)&&(Number(r.chain_id)>Number(chain)||(Number(r.chain_id)===Number(chain)&&BigInt(r.artwork_id)>BigInt(id)))));}
   if(q.has('order'))rows.sort((a,b)=>{for(const t of q.get('order').split(',')){const [k,d]=t.split('.'),v=cmp(a,b,k);if(v)return d==='desc'?-v:v;}return 0;});
   const total=rows.length,offset=Number(q.get('offset')||0);rows=rows.slice(offset,offset+Math.min(providerCap,Number(q.get('limit')||rows.length)));
   return opts.includeContentRange?{data:rows,contentRange:wrongRange?'0-9/*':rows.length?`${offset}-${offset+rows.length-1}/${total}`:`*/${total}`}:rows;
 }
 const zero=async()=>null;
 const ctx=vm.createContext({process:{env:{}},URL,URLSearchParams,Buffer,AbortController,AbortSignal,setTimeout,clearTimeout,console:{warn(){},error(){},log(){}},allowMethods:()=>true,validateArtworkId:x=>String(x||''),supabaseRest:rest,sendError:(res,e)=>res.status(e.statusCode||500).json({error:e.code||'INTERNAL_ERROR'}),getModerationAccess:async()=>({canModerate:false}),PUBLIC_PROFILE_SOURCE:'reviewed_profile_content',readArtworkAuraKinds:async()=>new Map(),withCatalogMintOrigins:async x=>x,readAuraBorderSetting:async()=>({enabled:false}),allowedArtworkUrl:()=>true,readArtworkMetadata:async url=>{metadata.push(url);return {name:url,image:'https://fixture.invalid/poster.png'};},readAIValuation:()=>null,MULTIMEDIA_NFT_COVER:'fixture',readNftOwnershipConfig:()=>null,readNftOwnershipBoundary:zero,readNftOwnership:zero,recheckNftOwnership:zero,recheckNftOwnershipBoundary:zero,readWithNftOwnershipRetry:fn=>fn()});
 vm.runInContext(source,ctx,{filename:'shipped-public-artworks.js'});
 async function get(query={}){const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(c){this.code=c;return this;},json(body){this.body=body;return this;}};await ctx.handler({method:'GET',query,headers:{}},res);return res;}
 return {get,calls,metadata};
}
const plain=x=>JSON.parse(JSON.stringify(x));
for(const size of [199,200,201])test(`an old creator survives ${size} global artworks`,async()=>{
 const old={...work(1,A),minted:true,token_id:'1',canonical_floor:'1000000000000000000'};
 const f=fixture([old,...Array.from({length:size-1},(_,i)=>work(i+2,B))],{tables:{v41_settlements:[{chain_id:84532,artwork_id:'1',auction_id:'1',settlement_status:'completed',winner:OWNER,token_id:'1',block_number:10,log_index:0,transaction_hash:'0xsettle'}],v41_resale_history:[{chain_id:84532,token_id:'1',buyer:NEXT,seller:OWNER,block_number:20,log_index:1,transaction_hash:'0xresale'}]}});
 const res=await f.get({creator:A.toUpperCase().replace(/^0X/,'0x'),limit:'24'});assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(res.body.count,1);const row=res.body.data[0];assert.equal(row.artwork_id,'1');assert.equal(row.auction_winner_address,OWNER);assert.equal(row.current_owner_address,NEXT);assert.equal(f.metadata.length,1);assert.ok(f.calls[0].includes('creator=ilike.'+A));assert.ok(f.calls.filter(p=>/^v41_(auctions|settlements|floor_history)\?/.test(p)).every(p=>p.includes('artwork_id=in.(1)')));assert.deepEqual(plain(res.body.creator_page),{has_more:false,next_cursor:null});
});
test('creator paging uses stable numeric ties across chains and cannot leak a different creator',async()=>{
 const f=fixture([work(10,A,84532,7),work(2,A,84532,7),work(2,A,11155111,7),work(9,A,84532,6),work(7,B,84532,999)],{hidden:['84532:10']});
 const first=await f.get({creator:A,limit:'2'});assert.equal(first.code,200,JSON.stringify(first.body));assert.deepEqual(plain(first.body.data.map(r=>r.id)),['v41:84532:2']);assert.deepEqual(plain(first.body.creator_page),{has_more:true,next_cursor:'7:84532:10'});assert.ok(first.body.suppressed_artwork_ids.includes('v41:84532:10'));
 const next=await f.get({creator:A,limit:'2',creator_cursor:first.body.creator_page.next_cursor});assert.equal(next.code,200,JSON.stringify(next.body));assert.deepEqual(plain(next.body.data.map(r=>r.id)),['v41:11155111:2','v41:84532:9']);assert.equal(next.body.creator_page.has_more,false);assert.equal(f.metadata.length,3);
});
test('provider row cap is explicit and scoped lifecycle pages are completed',async()=>{
 const rows=[{...work(1),minted:true,token_id:'1'},work(2)];const history=Array.from({length:5},(_,i)=>({chain_id:84532,token_id:'1',buyer:i===4?NEXT:OWNER,seller:OWNER,block_number:i+10,log_index:0,transaction_hash:'tx'+i}));
 const f=fixture(rows,{providerCap:1,tables:{v41_resale_history:history}});const first=await f.get({creator:A,limit:'24'});assert.equal(first.code,200,JSON.stringify(first.body));assert.equal(first.body.count,1);assert.equal(first.body.creator_page.has_more,true);const next=await f.get({creator:A,limit:'24',creator_cursor:first.body.creator_page.next_cursor});assert.equal(next.code,200,JSON.stringify(next.body));assert.equal(next.body.data[0].current_owner_address,NEXT);assert.ok(f.calls.some(p=>p.startsWith('v41_resale_history?')&&p.includes('offset=4')));assert.equal(next.body.creator_page.has_more,false);
});
test('malformed counted responses and failed lifecycle reads fail closed',async()=>{
 for(const opts of [{wrongRange:true},{failTable:'v41_settlements'}]){const f=fixture([work(1)],opts),res=await f.get({creator:A,limit:'24'});assert.equal(res.code,503,JSON.stringify(res.body));assert.equal(res.body.data,undefined);assert.equal(f.metadata.length,0);}
});
test('invalid cursor or creator input cannot reach a database query',async()=>{
 const f=fixture([work(1)]);for(const q of [{creator:'0xnot-an-address'},{creator:A,creator_cursor:'1:84532:0'},{creator:A,chain_id:84532,creator_cursor:'1:11155111:2'}])assert.equal((await f.get(q)).code,400);assert.equal(f.calls.length,0);
});

function profileFetch() {
 const source=fs.readFileSync('src/entries/profile.jsx','utf8');
 const start=/^([ \t]*)async function fetchProfileArtworks\(/m.exec(source);assert.ok(start);
 const tail=source.slice(start.index),end=new RegExp(`^${start[1]}}`,'m').exec(tail);assert.ok(end);
 const ctx=vm.createContext({FULL_GALLERY_LIMIT:200,selectedGallery:'created',filterCanonicalProfileArtworks:rows=>rows,loadPendingIndexerArtworks:()=>[],artworkIdentityKeys:row=>[row.id],sortNewestFirst:rows=>rows,mergePendingIndexerArtworks:(rows,pending)=>[...rows,...pending],window:{ArtSoulArtworkCard:{hasSafeMedia:()=>true}}});
 vm.runInContext(tail.slice(0,end.index+end[0].length)+'\nthis.fetch=fetchProfileArtworks;',ctx);return ctx.fetch;
}
test('profile follows a nonterminal empty creator page rather than showing a definitive empty state',async()=>{
 const calls=[],first=Object.assign([],{creator_page:{has_more:true,next_cursor:'7:84532:1'},suppressed_artwork_ids:['v41:84532:1']});
 const second=Object.assign([{id:'v41:84532:2'},{id:'v41:84532:1'}],{creator_page:{has_more:false,next_cursor:null}});
 const result=await profileFetch()({wallet_address:A},'created',{getPublicProjectionArtworks:async opts=>{calls.push(opts);return calls.length===1?first:second;}},{limit:24});
 assert.equal(calls.length,2);assert.equal(calls[1].creator_cursor,'7:84532:1');assert.deepEqual(plain(result.items.map(x=>x.id)),['v41:84532:2']);assert.equal(result.incomplete,undefined);
});
test('profile bounded continuation reports incomplete rather than treating an exhausted scan as empty',async()=>{
 let calls=0;const result=await profileFetch()({wallet_address:A},'created',{getPublicProjectionArtworks:async()=>Object.assign([],{creator_page:{has_more:true,next_cursor:`${++calls}:84532:1`}})},{limit:24});assert.equal(calls,8);assert.equal(result.incomplete,true);assert.equal(result.items.length,0);
});
