// Exercise the compiled public gallery and its actual receipt routes. Only the
// legacy feed and the backing REST read are fixture data. --auction connects
// the compiled controls to a fresh in-process EVM, never a real wallet.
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
  let local;
  if (process.argv.includes('--auction')) {
    process.env.HARDHAT_CONFIG = path.resolve('hardhat.local.config.cjs');
    local = await require('../../test/helpers/ordinary-browser.cjs').createOrdinaryBrowser();
    const tx = await local.core.connect(local.accounts[0]).registerArtwork('ipfs://gallery-browser-check');
    const receipt = await tx.wait();
    Object.assign(rows.at(-1), {creator: local.accounts[0].address.toLowerCase(), block_number: receipt.blockNumber,
      transaction_hash: receipt.hash, log_index: receipt.logs[0].index});
  }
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
      const intercept = async route => {
        const url = new URL(route.request().url()), pathname = url.pathname, query = Object.fromEntries(url.searchParams);
        if (url.hostname === 'bexigvqrunomwtjsxlej.supabase.co' && pathname.endsWith('/legacy.png'))
          return route.fulfill({ path: path.join(build, 'default-avatar.png') });
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
        if (pathname.startsWith('/api/')) {
          if (pathname === '/api/public/artworks' && !query.view && !query.core_address) {
            const full = rows.find(row => row.artwork_id === '10');
            const media = {file_url:'https://bexigvqrunomwtjsxlej.supabase.co/storage/v1/object/public/artworks/legacy.png', media_type:'image'};
            return route.fulfill({ json: { success: true, receipt_catalog: issuer, data: [{ id:'v41:84532:1', chain_id:84532,
              artwork_id:'1', title:'Earlier catalog work', creator:reg.creator, source:'v41_projection', status:'registered', block_number:41984340, transaction_hash:'0x' + 'a'.repeat(64),
              ...media }, {id:'v41:84532:10', chain_id:84532, artwork_id:'10', title:'Registered gallery work',
              creator:full.creator, transaction_hash:full.transaction_hash, registration_log_index:full.log_index, block_number:full.block_number,
              source:'v41_projection', status:'registered', ...media}] } });
          }
          if (pathname === '/api/public/artworks' || pathname === '/api/public/artwork-provenance') {
            const handler = pathname.endsWith('/artworks') ? artworks : provenance;
            const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
            await handler({ method:'GET', query }, res);
            if (res.code >= 400) console.error(pathname, res.code, res.body?.error || res.body?.code);
            return route.fulfill({ status: res.code, json: res.body });
          }
          return route.fulfill({ json: {} });
        }
        const resource = pathname === '/gallery' ? 'gallery.html' : /^\/artwork\/\d+$/.test(pathname) ? 'artwork.html' : pathname.slice(1);
        const file = path.resolve(build, resource);
        if (!file.startsWith(build + path.sep)) return route.abort();
        return route.fulfill({ path: file }).catch(() => route.abort());
      };
      await page.context().route('**/*', intercept);
      await page.goto(origin + '/gallery', { waitUntil: 'domcontentloaded' });
      const section = page.getByRole('region', { name: 'Base Sepolia registrations' });
      await section.getByRole('link', { name: 'Artwork #12 Registration recorded', exact:true }).waitFor().catch(async error => {
        console.error((await page.locator('#app').innerText()).slice(0,2000));
        throw error;
      });
      assert.equal(await section.getByRole('link').count(), 5);
      const richCard = page.locator('.gallery-results-grid a[href="/artwork/10?core_address=' + issuer.core_address + '&nft_address=' + issuer.nft_address + '"]').first();
      await richCard.waitFor();
      assert.equal(await section.getByRole('link', {name:'Artwork #10 Registration recorded', exact:true}).count(), 0);
      await section.getByRole('button', { name:'Older registrations' }).click();
      const work = section.getByRole('link', { name:'Artwork #1 Registration recorded', exact:true });
      await work.waitFor();
      await richCard.waitFor();
      const expected = `/artwork/1?core_address=${issuer.core_address}&nft_address=${issuer.nft_address}`;
      assert.equal(await work.getAttribute('href'), expected);
      assert.equal(await page.locator('a[href="/artwork/1"]').count(), 0, 'archive entries do not enter the pilot grid');
      const bounds = await work.boundingBox();
      assert.ok(bounds.width > 0 && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      await section.getByRole('button', { name:'Newer registrations' }).click();
      await section.getByRole('link', { name:'Artwork #12 Registration recorded', exact:true }).waitFor();
      await section.getByRole('button', { name:'Older registrations' }).click();
      await work.click();
      await page.getByText('Read-only contract record.', { exact:false }).waitFor();
      assert.equal(page.url(), origin + expected);
      assert.equal(await page.getByRole('button', { name:/place bid|buy now/i }).count(), 0);
      const share = page.getByRole('link', {name:'Share link', exact:true});
      const shareTarget = await share.evaluate(link => link.href);
      assert.equal(shareTarget, origin + expected);
      const opened = page.waitForEvent('popup');
      await share.click();
      const tab = await opened;
      await tab.getByText('Read-only contract record.', {exact:false}).waitFor();
      assert.equal(tab.url(), shareTarget);
      await tab.close();
      const clean = await browser.newPage({viewport:{width,height}});
      await clean.route('**/*', intercept);
      await clean.goto(shareTarget);
      await clean.getByText('Read-only contract record.', {exact:false}).waitFor();
      await clean.goto(origin + '/gallery?archive=1');
      await clean.getByRole('link', {name:'Earlier catalog work'}).click();
      await clean.getByRole('heading', {name:'Earlier catalog work'}).waitFor();
      assert.equal(await clean.getByRole('button', {name:/buy now|place bid|review in wallet/i}).count(), 0);
      const unknown = new URL(shareTarget);
      unknown.searchParams.set('nft_address', '0x' + '9'.repeat(40));
      await clean.goto(unknown.href);
      await clean.getByText('Error Loading Artwork', {exact:true}).waitFor();
      assert.equal(await clean.getByRole('heading', {name:'Earlier catalog work'}).count(), 0);
      await clean.close();
      if (local) {
        const opening = width > 500, account = local.accounts[opening ? 0 : 1].address;
        await local.selectWallet(account);
        await page.exposeFunction('requestLocalEvm', request => local.window.ethereum.request(request));
        await page.waitForFunction(() => window.ArtSoulContracts?.getConfiguredOrdinaryIssuer?.());
        const connect = () => page.evaluate(address => {
          window.web3Modal = {getWalletProvider: () => ({request: request => window.requestLocalEvm(request)})};
          window.ensureArtSoulWriteNetwork = async () => true;
          window.requestArtSoulWalletProvider = (provider, request) => provider.request(request);
          window.getCurrentChainId = () => 84532;
          window.currentWalletAddress = address;
          window.artsoulWalletStateSettled = true;
          window.artsoulSettledWalletState = {isConnected: true, address, chainId: 84532};
          window.dispatchEvent(new CustomEvent('artsoul:wallet-state-changed', {detail: window.artsoulSettledWalletState}));
        }, account);
        await connect();
        const panel = page.getByRole('region', {name:'Base Sepolia auction'});
        await panel.getByRole('button', {name:'Check auction'}).click();
        await panel.getByLabel(opening ? 'Starting price (test ETH)' : 'Your bid (test ETH)').fill('0.13');
        await panel.getByRole('button', {name:'Review terms'}).click();
        if (!opening) await panel.getByText('Deposit due now: 0.013 test ETH', {exact:false}).waitFor();
        await panel.getByRole('button', {name:'Review in wallet'}).click();
        await panel.getByText(opening ? 'Auction opened.' : 'Bid confirmed.', {exact:false}).waitFor();
        assert.equal(await local.core.auctionCount(), 1n);
        if (!opening) {
          const auction = await local.core.auctions(1);
          assert.equal(auction.highestBidder, account);
          const afterBidding = Number(auction.end) + 1;
          await local.evm.request({method:'evm_setNextBlockTimestamp', params:[afterBidding]});
          await local.evm.request({method:'evm_mine', params:[]});
          await page.clock.setFixedTime(new Date(afterBidding * 1000));
          await page.reload({waitUntil:'domcontentloaded'});
          await page.getByText('Read-only contract record.', {exact:false}).waitFor();
          await connect();
          for (const [terms, success] of [['Closing opens the payment window', 'Auction closed.'],
            ['Amount due now: 0.117 test ETH', 'Payment confirmed and NFT minted.']]) {
            await panel.getByRole('button', {name:'Check auction'}).click();
            await panel.getByText(terms, {exact:false}).first().waitFor().catch(async error => {
              console.error((await page.locator('#app').innerText()).slice(-1800));
              throw error;
            });
            await panel.getByRole('button', {name:'Review terms'}).click();
            await panel.getByRole('button', {name:'Review in wallet'}).click();
            await panel.getByText(success, {exact:false}).waitFor();
          }
          assert.equal(await local.nft.ownerOf(1), account);
          console.log('The collector bid, closed, paid the exact remainder and received NFT #1 in the local EVM.');
        }
      }
      await page.close();
      console.log(`Passed ${width}px gallery pagination, issuer navigation and guest read-only detail.`);
    }
  } finally { await browser.close(); local?.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
