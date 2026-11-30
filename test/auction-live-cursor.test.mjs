import assert from 'node:assert/strict';
import test from 'node:test';
import handler from '../src/api/routes/public/auction-live.js';

// No live services: all REST requests must be handled by the local fixture.
process.env.SUPABASE_URL = 'https://fixture.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-only';
const amount = '1000000000000000001';
const bidder = '0x' + 'ab'.repeat(20);
function response() {
  return { headers:{}, code:200, body:null,
    setHeader(k,v){this.headers[k.toLowerCase()]=v;},
    status(code){this.code=code;return this;},
    json(body){this.body=body;return this;}, end(){return this;}};
}
function coordinate(a,b) { return a.block_number-b.block_number || a.log_index-b.log_index; }
function row(i, chain=84532, auction='1') {
  return {chain_id:chain,auction_id:auction,artwork_id:'1',bidder,
    block_number:2+Math.floor(i/2),log_index:i%2,bid_amount:amount,
    transaction_hash:'fixture-'+chain+'-'+auction+'-'+i};
}
async function withFixture(events, run) {
  const previous = global.fetch;
  const reads=[];
  global.fetch = async (url, options) => {
    const u=new URL(url), p=u.searchParams;
    assert.equal(u.origin,'https://fixture.invalid');
    assert.equal(options.method,'GET');
    assert.equal(p.get('chain_id'),'eq.84532');
    assert.equal(p.get('auction_id'),'eq.1');
    if(u.pathname.endsWith('/v41_auctions')) return {ok:true,text:async()=>JSON.stringify([{
      chain_id:84532,auction_id:'1',artwork_id:'1',status:'active',current_bid:amount,current_bidder:bidder,
      end_time:'2099-01-01T00:00:00Z',last_updated_block:999,start_price:amount
    }])};
    assert.equal(u.pathname,'/rest/v1/v41_bids');
    assert.equal(p.get('limit'),'100');
    const clause=p.get('or');
    let cursor=null;
    if(clause){
      const match=/^\(block_number\.gt\.(\d+),and\(block_number\.eq\.(\d+),log_index\.gt\.(\d+)\)\)$/.exec(clause);
      assert.ok(match,'stable lexicographic cursor');
      assert.equal(match[1],match[2]);
      cursor={block_number:Number(match[1]),log_index:Number(match[3])};
    }
    const order=p.get('order');
    assert.ok(['block_number.asc,log_index.asc','block_number.desc,log_index.desc'].includes(order));
    const rows=events.filter(r=>r.chain_id===84532&&r.auction_id==='1'&&(!cursor||coordinate(r,cursor)>0))
      .sort((a,b)=>order.startsWith('block_number.asc')?coordinate(a,b):coordinate(b,a)).slice(0,100);
    reads.push({cursor,order});
    return {ok:true,text:async()=>JSON.stringify(rows)};
  };
  try { await run(reads); } finally { global.fetch=previous; }
}
async function get(cursor) {
  const res=response();
  const query={chain_id:'84532',auction_id:'1'};
  if(cursor){query.after_block=String(cursor.block_number);query.after_log=String(cursor.log_index);}
  await handler({method:'GET',query},res);
  assert.equal(res.code,200,JSON.stringify(res.body));
  assert.equal(res.headers['cache-control'],'private, no-store');
  assert.equal(res.body.count,res.body.bids.length);
  assert.equal(res.body.auction.highest_bid,'1.000000000000000001');
  return res.body;
}
for(const size of [0,100,101,250]){
  test(`cursor preserves all ${size} unread events including same-block logs`,async()=>{
    const originals=Array.from({length:size},(_,i)=>row(i));
    await withFixture([...originals,row(999,11155111),row(999,84532,'2')],async reads=>{
      // Deliberately use the same max-coordinate rule as the browser.
      let cursor={block_number:1,log_index:0}, actual=[];
      for(let page=0;page<5;page++){
        const body=await get(cursor);
        assert.ok(body.bids.length<=100);
        assert.deepEqual(body.bids.map(x=>x.bid_amount_wei),Array(body.bids.length).fill(amount));
        for(let i=1;i<body.bids.length;i++) assert.ok(coordinate(body.bids[i-1],body.bids[i])>0);
        actual.push(...body.bids);
        if(body.bids.length) cursor=body.bids[0];
        if(!body.has_more) break;
      }
      assert.ok(reads.every(r=>r.order==='block_number.asc,log_index.asc'));
      assert.deepEqual(actual.sort(coordinate).map(b=>b.transaction_hash),originals.map(b=>b.transaction_hash));
      assert.equal(new Set(actual.map(b=>b.transaction_hash)).size,size);
      assert.equal((await get(cursor)).count,0);
    });
  });
}
test('a page boundary within a block preserves the next log in that block',async()=>{
  const events=Array.from({length:102},(_,i)=>row(i));
  await withFixture(events,async()=>{
    const first=await get(events[0]);
    assert.equal(first.count,100);
    assert.equal(first.bids[0].log_index,0);
    const next=await get(first.bids[0]);
    assert.equal(next.count,1);
    assert.equal(next.bids[0].block_number,first.bids[0].block_number);
    assert.equal(next.bids[0].log_index,1);
    assert.equal(next.bids[0].transaction_hash,events[101].transaction_hash);
    assert.equal(next.has_more,false);
  });
});
test('initial history remains recent-first and does not pretend to be complete',async()=>{
  const events=Array.from({length:250},(_,i)=>row(i));
  await withFixture(events,async reads=>{
    const body=await get();
    assert.equal(reads[0].cursor,null);
    assert.equal(reads[0].order,'block_number.desc,log_index.desc');
    assert.equal(body.count,100);
    assert.equal(body.has_more,false);
    assert.deepEqual(body.bids.map(b=>b.transaction_hash),events.slice(-100).reverse().map(b=>b.transaction_hash));
  });
});
test('malformed successful response cannot masquerade as an empty incremental page',async()=>{
  const previous=global.fetch;
  global.fetch=async url=>({ok:true,text:async()=>new URL(url).pathname.endsWith('/v41_bids')?'{}':'[]'});
  try{
    const res=response();
    await handler({method:'GET',query:{chain_id:'84532',auction_id:'1',after_block:'1',after_log:'0'}},res);
    assert.equal(res.code,503);
    assert.equal(res.body.error,'AUCTION_ACTIVITY_UNAVAILABLE');
    assert.equal(res.body.bids,undefined);
    assert.equal(res.headers['cache-control'],'private, no-store');
  }finally{global.fetch=previous;}
});
