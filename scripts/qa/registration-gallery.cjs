// Exercise the compiled public gallery and its actual receipt routes. Only the
// legacy feed and the backing REST read are fixture data. Never opens a wallet.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const build = path.resolve(process.argv[2] || 'dist');
const origin = 'https://registration-fixture.test';

async function main() {
  const record = JSON.parse(await fs.readFile('docs/testnet/ordinary-auction-1-settlement.json', 'utf8'));
  const { default: artworks } = await import('../../src/api/routes/public/artworks.js');
  const { default: provenance } = await import('../../src/api/routes/public/artwork-provenance.js');
  Object.assign(process.env, { SUPABASE_URL: 'https://receipt-rows.test', SUPABASE_SERVICE_ROLE_KEY: 'fixture',
    ARTSOUL_NFT_OWNERSHIP_ENABLED: 'false', ARTSOUL_ORDINARY_RECEIPTS_ENABLED: 'true' });
  const issuer = { chain_id: record.chainId, core_address: record.coreAddress, nft_address: record.nftAddress };
  const reg = record.registration;
  const rows = ['12','10','9','7','5','3','2','1'].map(id => ({
    ...issuer, artwork_id: id, creator: reg.creator, block_number: reg.blockNumber, log_index: reg.logIndex, transaction_hash: reg.transactionHash,
    auction_id: null, token_id: null, price_wei: null, first_collector: null, sale_hash: null, sale_block: null, sale_log: null, mint_log: null, mint_time: null
  }));
  global.fetch = async input => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://receipt-rows.test/rest/v1/ordinary_artwork_receipts');
    const condition = url.searchParams.get('artwork_id');
    const match = rows.filter(row => !condition || (condition.startsWith('eq.') ? row.artwork_id === condition.slice(3)
      : BigInt(row.artwork_id) < BigInt(condition.slice(3))));
    const page = match.slice(0,Number(url.searchParams.get('limit')));
    return Response.json(page, { headers: { 'Content-Range': `0-${page.length - 1}/${match.length}` } });
  };
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, headless: true, args: ['--mute-audio'] });
  try {
    for (const [width, height] of [[1440,900],[430,932]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => console.error(error.message));
      await page.route('**/*', async route => {
        const url = new URL(route.request().url()), pathname = url.pathname, query = Object.fromEntries(url.searchParams);
        if (url.hostname === 'bexigvqrunomwtjsxlej.supabase.co' && pathname.endsWith('/legacy.png'))
          return route.fulfill({ path: path.join(build, 'default-avatar.png') });
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
        if (pathname.startsWith('/api/')) {
          if (pathname === '/api/public/artworks' && !query.view && !query.core_address) {
            return route.fulfill({ json: { success: true, receipt_catalog: issuer, data: [{ id:'v41:84532:1', chain_id:84532,
              artwork_id:'1', title:'Earlier catalog work', creator:reg.creator, source:'v41_projection', status:'registered',
              file_url:'https://bexigvqrunomwtjsxlej.supabase.co/storage/v1/object/public/artworks/legacy.png', media_type:'image' }] } });
          }
          if (pathname === '/api/public/artworks' || pathname === '/api/public/artwork-provenance') {
            const handler = pathname.endsWith('/artworks') ? artworks : provenance;
            const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
            await handler({ method:'GET', query }, res);
            return route.fulfill({ status: res.code, json: res.body });
          }
          return route.fulfill({ json: {} });
        }
        const resource = pathname === '/gallery' ? 'gallery.html' : /^\/artwork\/\d+$/.test(pathname) ? 'artwork.html' : pathname.slice(1);
        const file = path.resolve(build, resource);
        if (!file.startsWith(build + path.sep)) return route.abort();
        return route.fulfill({ path: file }).catch(() => route.abort());
      });
      await page.goto(origin + '/gallery', { waitUntil: 'domcontentloaded' });
      const section = page.getByRole('region', { name: 'Base Sepolia registrations' });
      await section.getByRole('link', { name: 'Artwork #12 Registration recorded', exact:true }).waitFor().catch(async error => {
        console.error((await page.locator('#app').innerText()).slice(0,2000));
        throw error;
      });
      assert.equal(await section.getByRole('link').count(), 6);
      await section.getByRole('button', { name:'Older registrations' }).click();
      const work = section.getByRole('link', { name:'Artwork #1 Registration recorded', exact:true });
      await work.waitFor();
      const expected = `/artwork/1?core_address=${issuer.core_address}&nft_address=${issuer.nft_address}`;
      assert.equal(await work.getAttribute('href'), expected);
      assert.equal(await page.locator('a[href="/artwork/1"]').count() > 0, true, 'the previous catalog retains its distinct route');
      const bounds = await work.boundingBox();
      assert.ok(bounds.width > 0 && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      await section.getByRole('button', { name:'Newer registrations' }).click();
      await section.getByRole('link', { name:'Artwork #12 Registration recorded', exact:true }).waitFor();
      await section.getByRole('button', { name:'Older registrations' }).click();
      await work.click();
      await page.getByText('Read-only contract record.', { exact:false }).waitFor();
      assert.equal(page.url(), origin + expected);
      assert.equal(await page.getByRole('button', { name:/place bid|buy now/i }).count(), 0);
      await page.close();
      console.log(`Passed ${width}px gallery pagination, distinct issuer navigation and read-only detail.`);
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
