const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

// Evaluate the actual shipped route with isolated synthetic dependencies.
// This does not open a socket, use real credentials, or contact Supabase.
const source = fs.readFileSync('src/api/routes/public/artworks.js','utf8')
  .replace(/^import[^\n]*\n/gm,'')
  .replace('export default async function handler','this.handler = async function handler')
  .replace(/^export (?!default)/gm,'');
const creator = '0x' + 'a1'.repeat(20);
const uri = id => 'https://fixture.invalid/metadata/'+id+'.json';
function fixture({count=200,shared=false,hidden=[],beforeMetadata,read}={}) {
  const rows = Array.from({length:count},(_,i)=>({chain_id:84532,artwork_id:String(i+1),creator,
    metadata_uri:uri(shared ? i%4 : i+1),minted:false,token_id:'',active_auction_id:'',
    canonical_floor:'0',block_number:i+1,last_updated_block:i+1,log_index:0,
    transaction_hash:'0x'+String(i+1).padStart(64,'0'),indexed_at:'2026-01-01T00:00:00Z'}));
  const blocked = new Set(hidden.map(String)), calls=[];
  let active=0,peak=0,visibilityInvalid=false;
  function matches(r,p,k){const v=p.get(k);return !v || (v.startsWith('eq.') ? String(r[k])===v.slice(3) : v.startsWith('in.(') ? v.slice(4,-1).split(',').includes(String(r[k])) : true);}
  async function rest(path){const [table,raw]=path.split('?');const p=new URLSearchParams(raw);
    if(table==='artwork_moderation_visibility'&&visibilityInvalid)return {message:'invalid response'};
    let found=table==='v41_artworks'?[...rows].reverse():table==='artwork_moderation_visibility'?rows.filter(r=>blocked.has(r.artwork_id)).map(r=>({chain_id:r.chain_id,artwork_id:r.artwork_id,hidden:true})):[];
    found=found.filter(r=>['chain_id','artwork_id','token_id','creator'].every(k=>matches(r,p,k)));
    return found.slice(0,Number(p.get('limit'))||found.length);
  }
  async function metadata(url){calls.push(url);active++;peak=Math.max(peak,active);
    try{beforeMetadata?.({url,blocked,invalidate:()=>{visibilityInvalid=true;}});await new Promise(resolve=>setImmediate(resolve));
      return read?await read(url):{name:'Artwork '+url.split('/').pop(),description:'Fixture',image:'https://fixture.invalid/poster.png'};
    }finally{active--;}}
  const zero=async()=>null;
  const ctx=vm.createContext({process:{env:{}},URL,URLSearchParams,Buffer,AbortController,AbortSignal,setTimeout,clearTimeout,console:{warn(){},error(){},log(){}},
    allowMethods:()=>true,validateArtworkId:x=>String(x||''),supabaseRest:rest,
    sendError:(res,e)=>res.status(e.statusCode||500).json({error:e.code||'INTERNAL_ERROR'}),
    getModerationAccess:async()=>({canModerate:false}),PUBLIC_PROFILE_SOURCE:'reviewed_profile_content',readArtworkAuraKinds:async()=>new Map(),withCatalogMintOrigins:async x=>x,readAuraBorderSetting:async()=>({enabled:false}),
    allowedArtworkUrl:()=>true,readArtworkMetadata:metadata,readAIValuation:()=>null,MULTIMEDIA_NFT_COVER:'fixture',
    readNftOwnershipConfig:()=>null,readNftOwnershipBoundary:zero,readNftOwnership:zero,recheckNftOwnership:zero,recheckNftOwnershipBoundary:zero,readWithNftOwnershipRetry:fn=>fn()});
  vm.runInContext(source,ctx,{filename:'shipped-public-artworks.js'});
  async function get(query={}){const res={headers:{},setHeader(k,v){this.headers[k]=v;},status(c){this.code=c;return this;},json(body){this.body=body;return this;}};await ctx.handler({method:'GET',query,headers:{}},res);return res;}
  return {get,rows,calls,blocked,peak:()=>peak};
}

test('cold list selects the visible response page before reading originals, warm and expanded pages reuse metadata',async()=>{
  const f=fixture({hidden:['200']});
  const first=await f.get({limit:'24'});
  assert.equal(first.code,200,JSON.stringify(first.body));assert.equal(first.body.count,24);assert.equal(f.calls.length,24);assert.ok(f.peak()<=8);assert.ok(!f.calls.includes(uri(200)));
  assert.equal(first.body.data[0].artwork_id,'199');assert.equal(first.body.data[0].title,'Artwork 199.json');assert.equal(first.body.data[0].media_url,'https://fixture.invalid/poster.png');
  assert.ok(first.body.suppressed_artwork_ids.includes('v41:84532:200'));
  const warm=await f.get({limit:'24'});assert.equal(warm.code,200);assert.equal(f.calls.length,24);assert.deepEqual(JSON.parse(JSON.stringify(warm.body.data)),JSON.parse(JSON.stringify(first.body.data)));
  const bigger=await f.get({limit:'48'});assert.equal(bigger.code,200);assert.equal(bigger.body.count,48);assert.equal(f.calls.length,48);assert.ok(f.peak()<=8);
});
test('200 selected originals remain bounded to eight simultaneous reads',async()=>{
  const f=fixture();const res=await f.get({limit:'200'});assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(res.body.count,200);assert.equal(f.calls.length,200);assert.ok(f.peak()<=8);assert.ok(f.peak()>1);
});
test('simultaneous list reads and duplicate immutable URIs share in-flight original reads',async()=>{
  const f=fixture({count:24,shared:true});const result=await Promise.all([f.get({limit:'24'}),f.get({limit:'24'})]);
  for(const res of result){assert.equal(res.code,200,JSON.stringify(res.body));assert.equal(res.body.count,24);}assert.equal(f.calls.length,4);assert.ok(f.peak()<=8);
});
test('a hide while a cold page is hydrating wins over the selected response',async()=>{
  const f=fixture({count:10,beforeMetadata:({blocked})=>blocked.add('10')});const res=await f.get({limit:'10'});assert.equal(res.code,200);assert.equal(res.body.count,9);assert.ok(!res.body.data.some(c=>c.artwork_id==='10'));assert.ok(res.body.suppressed_artwork_ids.includes('v41:84532:10'));assert.equal(res.headers['Cache-Control'],'private, no-store');
});
test('a malformed visibility response while hydrating must not publish cards',async()=>{
  const f=fixture({count:10,beforeMetadata:({invalidate})=>invalidate()});const res=await f.get({limit:'10'});assert.equal(res.code,503);assert.equal(res.body.data,undefined);assert.equal(res.headers['Cache-Control'],'private, no-store');
});
test('failed metadata work releases the in-flight slot and the next request can recover',async()=>{
  let fail=true;const f=fixture({count:1,read:async()=>{if(fail)throw Error('fixture read failure');return {name:'Recovered',image:'https://fixture.invalid/poster.png'};}});
  assert.equal((await f.get({limit:'1'})).code,500);fail=false;const res=await f.get({limit:'1'});assert.equal(res.code,200);assert.equal(res.body.data[0].title,'Recovered');assert.equal(f.calls.length,2);
});
