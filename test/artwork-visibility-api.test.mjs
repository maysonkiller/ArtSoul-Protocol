import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.SESSION_SECRET = 'test-session-secret';

const [{ default: publicArtworksHandler }, { default: moderationHandler }, { setWalletSession }] = await Promise.all([
  import('../src/api/routes/public/artworks.js'),
  import('../src/api/routes/moderation/artwork-visibility.js'),
  import('../src/api/backend.js')
]);

const staffWallet = '0x1111111111111111111111111111111111111111';
const creatorWallet = '0x2222222222222222222222222222222222222222';
const metadata = encodeURIComponent(JSON.stringify({
  name: 'Visibility test',
  description: 'Test artwork',
  image: 'https://example.com/art.png'
}));
let activeRole = 'admin';
let rpcCalls = [];
let visibilityReadCalls = 0;
let visibilityUnavailable = false;
let extraHiddenWork = null;
let holdExactArtworkSeven = false;
let releaseExactArtworkSeven = null;
let exactLookupCalls = [];

const artworks = [1, 2, 3, 4, 5, 6, 7].map(id => ({
  chain_id: 84532,
  artwork_id: String(id),
  creator: creatorWallet,
  metadata_uri: `data:application/json,${metadata}`,
  minted: id === 3 || id === 6,
  active_auction_id: [3, 5, 6].includes(id) ? '0' : String(id),
  token_id: id === 3 || id === 6 ? String(id) : '0',
  indexed_at: '2026-06-29T00:00:00Z',
  last_updated_at: '2026-06-29T00:00:00Z',
  block_number: 100 + id,
  last_updated_block: 100 + id,
  transaction_hash: `0x${String(id).padStart(64, '0')}`
}));

const auctions = [
  {
    chain_id: 84532,
    auction_id: '1',
    artwork_id: '1',
    status: 'active',
    end_time: '2099-06-29T00:00:00Z',
    start_price: '1000000000000000',
    current_bid: '0',
    current_bidder: '0x0000000000000000000000000000000000000000'
  },
  {
    chain_id: 84532,
    auction_id: '2',
    artwork_id: '2',
    status: 'defaulted_no_bids',
    end_time: '2026-01-01T00:00:00Z',
    start_price: '1000000000000000',
    current_bid: '0',
    current_bidder: '0x0000000000000000000000000000000000000000'
  },
  {
    chain_id: 84532,
    auction_id: '4',
    artwork_id: '4',
    status: 'active',
    end_time: '2099-06-29T00:00:00Z',
    start_price: '1000000000000000',
    current_bid: '0',
    current_bidder: '0x0000000000000000000000000000000000000000'
  },
  {
    chain_id: 84532,
    auction_id: '7',
    artwork_id: '7',
    status: 'settlement_pending',
    end_time: '2026-06-29T00:00:00Z',
    start_price: '1000000000000000',
    current_bid: '2000000000000000',
    current_bidder: staffWallet
  }
];

function restRows(pathname) {
  if (pathname === 'v41_artworks') return artworks;
  if (pathname === 'v41_auctions') return auctions;
  if (pathname === 'v41_resale_listings') {
    return [{ chain_id: 84532, token_id: '3', active: true, price: '2000000000000000', seller: staffWallet }];
  }
  if (pathname === 'artwork_moderation_visibility') {
    const hidden = [{ chain_id: 84532, artwork_id: '4', hidden: true, hidden_reason: 'Test hide' }];
    if (extraHiddenWork) hidden.push({ chain_id: 84532, artwork_id: extraHiddenWork, hidden: true });
    return hidden;
  }
  if (pathname === 'artsoul_staff_roles') {
    return activeRole ? [{ role: activeRole }] : [];
  }
  if (pathname === 'profiles' || pathname === 'public_profile_content') {
    return [{
      wallet_address: staffWallet,
      twitter_id: 'x-id',
      twitter_handle: 'staff',
      twitter_username: 'staff',
      discord_id: 'discord-id',
      discord_username: 'staff'
    }];
  }
  return [];
}

global.fetch = async (url, options = {}) => {
  const parsed = new URL(url);
  const restPath = parsed.pathname.split('/rest/v1/')[1] || '';
  const pathname = restPath.split('/')[0];
  let body;

  if (holdExactArtworkSeven) {
    exactLookupCalls.push(pathname);
    if (pathname === 'v41_artworks' && parsed.searchParams.get('artwork_id') === 'eq.7') {
      await new Promise(resolve => {
        releaseExactArtworkSeven = resolve;
      });
    }
  }

  if (restPath === 'rpc/set_artwork_moderation_visibility') {
    const payload = JSON.parse(options.body || '{}');
    rpcCalls.push(payload);
    body = [{
      chain_id: payload.p_chain_id,
      artwork_id: payload.p_artwork_id,
      hidden: payload.p_hidden,
      hidden_reason: payload.p_reason,
      hidden_by: payload.p_actor_wallet
    }];
  } else {
    if (pathname === 'artwork_moderation_visibility') {
      visibilityReadCalls += 1;
      if (visibilityUnavailable) return {ok:false,status:503,text:async()=> '{}' };
    }
    body = restRows(pathname);
  }

  if (options.headers?.Prefer === 'count=exact' || pathname === 'artwork_moderation_visibility') {
    const q = parsed.searchParams;
    const rows = body.filter(row => ['chain_id', 'artwork_id', 'token_id', 'creator'].every(key => {
      const value = q.get(key);
      if (!value) return true;
      if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
      if (value.startsWith('ilike.')) return String(row[key]).toLowerCase() === value.slice(6);
      if (value.startsWith('in.(')) return value.slice(4,-1).split(',').includes(String(row[key]));
      return false;
    }));
    if (q.get('order')) rows.sort((a,b) => {
      for (const term of q.get('order').split(',')) {
        const [key,direction] = term.split('.');
        const delta = Number(a[key] || 0) - Number(b[key] || 0);
        if (delta) return direction === 'desc' ? -delta : delta;
      }
      return 0;
    });
    const offset=Number(q.get('offset')||0), limit=Number(q.get('limit')||rows.length);
    body=rows.slice(offset,offset+limit);
    return {ok:true,status:200,headers:new Headers({'Content-Range':body.length ? `${offset}-${offset+body.length-1}/${rows.length}` : `*/${rows.length}`}),text:async()=>JSON.stringify(body)};
  }
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify(body);
    }
  };
};

function responseMock() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
    end() {
      return this;
    }
  };
}

function sessionCookie(wallet = staffWallet) {
  const response = responseMock();
  setWalletSession(response, wallet);
  return response.headers['Set-Cookie'].split(';')[0];
}

async function callPublic(query, cookie = '') {
  const response = responseMock();
  await publicArtworksHandler({ method: 'GET', query, headers: { cookie } }, response);
  return response;
}

test('Discover includes every published lifecycle state except moderator-hidden works', async () => {
  const response = await callPublic({ limit: '100' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data.map(row => row.artwork_id), ['1', '2', '3', '5', '6', '7']);
});

test('Auctions includes only live auctions', async () => {
  const response = await callPublic({ view: 'auctions', limit: '100' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data.map(row => row.artwork_id), ['1']);
});

test('a warm feed and detail reflect moderation changes and return a retryable error if visibility is unavailable', async () => {
  const feed = {limit:'100'}, detail = {id:'v41:84532:1'};
  try {
    for (const query of [feed,detail]) assert.equal((await callPublic(query)).statusCode,200);
    extraHiddenWork = '1';
    for (const query of [feed,detail]) {
      const res = await callPublic(query);
      assert.equal(res.statusCode,200);
      assert.ok(res.body.data.every(row => row.artwork_id !== '1'));
    }
    visibilityUnavailable = true;
    for (const query of [feed,detail]) {
      const res = await callPublic(query);
      assert.equal(res.statusCode,503);
      assert.equal(res.headers['Cache-Control'],'private, no-store');
      assert.equal(res.body.data,undefined);
    }
  } finally { extraHiddenWork = null; visibilityUnavailable = false; }
  assert.ok((await callPublic(detail)).body.data.some(row => row.artwork_id === '1'));
});

test('Marketplace includes only minted active resale listings', async () => {
  const response = await callPublic({ view: 'marketplace', limit: '100' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data.map(row => row.artwork_id), ['3']);
});

test('Collections remains unchanged', async () => {
  const response = await callPublic({ view: 'collections', limit: '100' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data, []);
});

test('creator profile includes inactive lifecycle rows but excludes moderator-hidden rows', async () => {
  const response = await callPublic({ creator: creatorWallet, limit: '100' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data.map(row => row.artwork_id), ['7', '6', '5', '3', '2', '1']);
  assert.deepEqual(response.body.suppressed_artwork_ids, ['v41:84532:4']);
});

test('an exact artwork starts independent projection reads before its artwork row returns', async () => {
  holdExactArtworkSeven = true;
  releaseExactArtworkSeven = null;
  exactLookupCalls = [];

  const pending = callPublic({ id: 'v41:84532:7' });
  for (let index = 0; index < 5; index += 1) await Promise.resolve();

  const callsBeforeArtwork = [...exactLookupCalls];
  const release = releaseExactArtworkSeven;
  holdExactArtworkSeven = false;
  release?.();
  const response = await pending;

  assert.equal(typeof release, 'function', 'the artwork read must have reached the held request');
  assert.ok(callsBeforeArtwork.includes('v41_auctions'), 'auction projection must start in parallel');
  assert.ok(callsBeforeArtwork.includes('v41_bids'), 'bid projection must start in parallel');
  assert.ok(callsBeforeArtwork.includes('v41_settlements'), 'settlement projection must start in parallel');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.data.map(row => row.artwork_id), ['7']);
});

test('hidden direct artwork is unavailable publicly but visible to authorized staff', async () => {
  const publicResponse = await callPublic({ id: 'v41:84532:4' });
  assert.equal(publicResponse.body.data.length, 0);

  activeRole = 'admin';
  const staffResponse = await callPublic({ id: 'v41:84532:4' }, sessionCookie());
  assert.equal(staffResponse.body.data.length, 1);
  assert.equal(staffResponse.body.data[0].moderation_hidden, true);
});

test('authenticated owners cannot write while the Admin workspace is disabled', async () => {
  activeRole = '';
  const response = responseMock();
  await moderationHandler({
    method: 'POST',
    query: {},
    headers: { cookie: sessionCookie() },
    body: { chain_id: 84532, artwork_id: '1', hidden: true, reason: 'Not allowed' }
  }, response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error, 'PROTOCOL_ADMIN_DISABLED');
});

test('guest moderation reads are a quiet access probe and expose no visibility data', async () => {
  visibilityReadCalls = 0;
  const response = responseMock();
  await moderationHandler({
    method: 'GET',
    query: { chain_id: 84532, artwork_id: '4' },
    headers: {}
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.access.canModerate, false);
  assert.equal(response.body.data, null);
  assert.equal(visibilityReadCalls, 0);
});

test('authorized staff reads retain access to moderation visibility data', async () => {
  activeRole = 'admin';
  visibilityReadCalls = 0;
  const response = responseMock();
  await moderationHandler({
    method: 'GET',
    query: { chain_id: 84532, artwork_id: '4' },
    headers: { cookie: sessionCookie() }
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.access.canModerate, true);
  assert.equal(response.body.data.hidden, true);
  assert.equal(visibilityReadCalls, 1);
});

test('legacy staff discovery cannot bypass a disabled Admin workspace', async () => {
  activeRole = 'admin';
  rpcCalls = [];
  const response = responseMock();
  await moderationHandler({
    method: 'POST',
    query: {},
    headers: { cookie: sessionCookie() },
    body: { chain_id: 84532, artwork_id: '1', hidden: true, reason: 'Copyright review' }
  }, response);

  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error, 'PROTOCOL_ADMIN_DISABLED');
  assert.equal(rpcCalls.length, 0);
});
