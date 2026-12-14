// node scripts/qa/artwork-card-parity.cjs [report-folder]
// ARTSOUL_CARD_SOURCE can point to an exported source tree. No API or wallet access.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {chromium, webkit} = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');
const root = path.resolve(__dirname, '../..');
const source = path.resolve(process.env.ARTSOUL_CARD_SOURCE || root);
const report = process.argv[2];
const origin = 'https://cards.artsoul.test';
const assets = new Map();
const load = (name, base = source) => fs.readFileSync(path.resolve(base, name));
const mime = {'.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2'};
for (const name of ['src/ui/artwork-url.js','src/ui/components/artwork-card.js','src/ui/components/aura-frame.js']) {
    assets.set('/' + name, load(name));
}
for (const name of ['react','react-dom']) assets.set('/' + name + '.js', load('node_modules/' + name + '/umd/' + name + '.production.min.js',root));
for (const name of ['brand/base.svg','brand/eth.png','fonts/inter-v21/inter-latin.woff2']) assets.set('/' + name, load('public/' + name));
assets.set('/work.svg',load('docs/design/study-assets/motion-poster.svg',root));

function fixture(surface) {
    const gallery = surface === 'gallery';
    const html = load(gallery ? 'gallery.html' : 'index.html').toString();
    const styles = [...html.matchAll(/<link rel="stylesheet" href="(\/[\w./-]+\.css)(?:\?[^"]*)?">|<style>[\s\S]*?<\/style>/g)].map(match => {
        if (match[1]) assets.set(match[1], load(match[1].slice(1)));
        return match[0];
    }).join('\n');
    const grid = gallery ? '<main class="gallery-page-main site-page-container py-6"><div class="gallery-results-grid"></div></main>' :
        '<main id="homeSection" class="section active site-page-container relative z-10"><div id="homeDiscovery"' +
        (surface === 'current' ? ' data-current-home' : '') + '><div class="home-spotlight mb-12"><div class="home-grid" data-count="4">' +
        '<div class="gallery" id="artworkGallery"></div></div></div></div></main>';
    return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + styles + '<body>' + grid +
        '<script src="/react.js"></script><script src="/react-dom.js"></script><script src="/src/ui/artwork-url.js"></script>' +
        '<script src="/src/ui/components/artwork-card.js"></script>';
}

async function render({surface,theme}) {
    document.documentElement.className = document.body.className = theme;
    const aura = await import('/src/ui/components/aura-frame.js');
    window.ArtSoulArtworkAura = aura.projectedArtworkAura;
    window.ArtSoulAuraCaption = aura.auraCaption;
    const api = window.ArtSoulArtworkCard;
    const props = [];
    const now = Date.now();
    const states = [
        {minted:true, status:'sold'}, {minted:false, status:'ended_no_bids'},
        {minted:false, status:'ended', final_price:'0.0001'},
        {minted:false, active_auction_id:1, auction_end_time:now+3780000, auction_original_end_time:now+3600000, start_price:'0.0001'},
        {minted:false, active_auction_id:2, auction_end_time:now+3780000, current_bid:'0.0001'}
    ];
    for (const [i,state] of states.entries()) {
        if (i === 2 && surface === 'current') break;
        for (const founder of [false,true]) {
            const id = props.length + 1;
            const artwork = {
                chain_id:84532, artwork_id:id, source:'v41_projection', file_url:'/work.svg', file_type:'image',
                title:['ArtSoul','Study','Nocturne','Meridian','Orbit'][i], creator_name:founder ? 'Artist' : 'Forest',
                ...state, aura_kind:founder ? 'founder' : 'none', founder_origin_verified:founder,
                creator_identity_verified:founder, aura_border_text:founder && i !== 2
            };
            props.push({artwork, href:'/artwork/' + id, minimal:true, surface:surface === 'gallery' ? 'gallery' : 'homepage'});
        }
    }
    if (surface === 'gallery') {
        ReactDOM.createRoot(document.querySelector('.gallery-results-grid')).render(
            props.map(p => React.createElement(api.ReactCard, {...p,key:p.artwork.artwork_id})));
    } else for (const p of props) document.querySelector('#artworkGallery').append(api.createCardElement(p.artwork,p));
    return props.length;
}

function inspect(card) {
    const issues = [];
    const rect = card.getBoundingClientRect();
    const node = name => card.querySelector('.artsoul-' + name);
    const box = name => {
        const el = node(name);
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.top < rect.top - 1 || r.bottom > rect.bottom + 1 ||
            r.left < rect.left - 1 || r.right > rect.right + 1) issues.push('outside: ' + name);
        const style = getComputedStyle(el);
        if ((style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) ||
            (style.overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1)) issues.push('clipped: ' + name);
        return r;
    };
    const media = box('card-media'), title = box('card-title'), network = box('chain-marker'), creator = box('card-creator');
    const status = box(node('card-countdown') ? 'card-countdown' : 'card-status');
    const menu = box('card-menu-toggle'), label = box('card-price-label'), price = box('card-price');
    const clock = node('card-countdown');
    if (clock && clock.scrollWidth > clock.clientWidth + 1) issues.push('countdown overflow');
    const overlaps = (a,b) => a.right > b.left + .5 && a.left < b.right - .5 && a.top < b.bottom - .5 && a.bottom > b.top + .5;
    if (overlaps(title,network) || overlaps(status,menu) || overlaps(label,price) ||
        media.bottom > Math.min(title.top,network.top) + .5 || Math.max(title.bottom,network.bottom) > creator.top + .5 ||
        creator.bottom > Math.min(label.top,price.top) + .5) issues.push('overlap');
    const founder = !!node('founder-label');
    if (founder) {
        if (!node('card-creator').textContent.includes('Creator: Artist')) issues.push('missing author');
        const byline = node('card-creator').querySelector('.artsoul-identity-name');
        if (!byline || byline.scrollWidth > byline.clientWidth + 1) issues.push('short name truncated');
        const check = box('card-identity-check'), badge = box('founder-label');
        if (overlaps(check,badge) || check.top < creator.top - .5 || check.bottom > creator.bottom + .5 || badge.right > creator.right + .5)
            issues.push('creator badge');
        // A caption painted over a line can hide its first letters without causing overflow.
        const frame = getComputedStyle(card,'::after');
        const band = parseFloat(frame.paddingLeft) + parseFloat(frame.borderLeftWidth);
        const content = {status,menu,title,network,creator,label,price};
        if (node('card-media-badge').getClientRects().length) content.kind = box('card-media-badge');
        for (const [name,r] of Object.entries(content)) {
            const space = Math.min(r.left-rect.left,rect.right-r.right,r.top-rect.top,rect.bottom-r.bottom);
            if (space < band) issues.push('under frame: ' + name + ' (' + space + ' < ' + band + ')');
        }
    }
    if (Math.min(label.top,price.top) - creator.bottom > creator.height + 1) issues.push('gap over one line');
    if (document.documentElement.scrollWidth > innerWidth) issues.push('page overflow');
    const offset = r => r.top - rect.top;
    return {founder, caption:!!node('aura-caption'), issues, label:node('card-price-label').textContent, value:node('card-price').textContent,
        metrics:{width:rect.width, height:rect.height, mediaWidth:media.width, mediaHeight:media.height, mediaTop:offset(media),
            title:offset(title), network:offset(network), creator:offset(creator), status:offset(status), label:offset(label),
            price:offset(price), gap:Math.min(label.top,price.top)-creator.bottom}};
}

const results = [];
async function run(engine, browserName, surfaces) {
    const browser = await engine.launch(browserName === 'chromium' ? {channel:process.env.CHROMIUM_CHANNEL} : {});
    try {
        for (const width of [1366,1440,320,360,390,430]) {
            const mobile = width < 768;
            const page = await browser.newPage({viewport:{width,height:mobile ? 844 : 768},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
            page.setDefaultTimeout(5000);
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.origin !== origin || !assets.has(url.pathname)) return route.abort();
                return route.fulfill({body:assets.get(url.pathname),contentType:mime[path.extname(url.pathname)] || 'text/html'});
            });
            for (const surface of surfaces) for (const theme of ['future','classic']) {
                await page.goto(origin + '/' + surface);
                const count = await page.evaluate(render,{surface,theme});
                await page.waitForFunction(count => document.querySelectorAll('.artsoul-card-menu-toggle').length === count,count);
                await page.evaluate(async () => {
                    await Promise.all([...document.images].map(img => {
                        img.loading = 'eager';
                        return img.decode();
                    }));
                    await document.fonts.ready;
                });
                const cards = await Promise.all((await page.locator('.artsoul-artwork-card').all()).map(card => card.evaluate(inspect)));
                if (report && [1366,320,390].includes(width)) await page.screenshot({path:path.join(report,[browserName,width,surface,theme].join('-') + '.png'),fullPage:true});
                for (let i=0; i<count; i+=2) {
                    const [plain,founder] = cards.slice(i,i+2);
                    const issues = [...errors,...plain.issues,...founder.issues];
                    if (plain.founder || !founder.founder || founder.caption !== (i !== 4) || plain.label !== founder.label ||
                        plain.value !== founder.value) issues.push('fixture mismatch');
                    for (const [key,x] of Object.entries(plain.metrics)) {
                        if (Math.abs(x - founder.metrics[key]) > 1) issues.push(key);
                    }
                    results.push({browserName,width,surface,theme,plain,founder,issues});
                }
            }
            await page.close();
        }
    } finally { await browser.close(); }
}

(async () => {
    const surfaces = ['home','gallery'];
    if (load('index.html').includes('data-current-home')) surfaces.push('current');
    for (const surface of surfaces) assets.set('/' + surface,fixture(surface));
    if (report) fs.mkdirSync(report,{recursive:true});
    await run(chromium,'chromium',surfaces);
    await run(webkit,'webkit',surfaces);
    const failed = results.filter(r => r.issues.length);
    const css = crypto.createHash('sha256').update(assets.get('/unified-styles.css')).digest('hex');
    if (report) fs.writeFileSync(path.join(report,'geometry.json'),JSON.stringify({css,results},null,2));
    console.log({css,passed:results.length-failed.length,failed:failed.length,total:results.length});
    if (failed.length) {
        console.error(failed[0]);
        process.exitCode = 1;
    }
})().catch(error => {console.error(error); process.exitCode = 1;});
