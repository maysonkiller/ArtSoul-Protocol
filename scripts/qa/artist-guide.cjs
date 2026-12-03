// The opt-in config exists only in this intercepted browser fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright-core');

async function run() {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    const origin = 'https://artist-guide.test';
    const path = '/artwork/1?core_address=0xc4b756b6e3714e4bab6e7dd4965400f390403cd2&nft_address=0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c';
    try {
        for (const width of [1440, 430]) {
            const page = await browser.newPage({ viewport: {width, height:900} });
            let enabled = false;
            await page.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin !== origin) return route.abort();
                if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:
                    '<div data-visit-page="/" hidden></div><button data-open-visit-guide>How it works</button>' +
                    '<script type="module">import {installFirstVisitGuide} from "/first-visit-guide.js";installFirstVisitGuide(window,document)</script>' });
                if (url.pathname === '/fixture.mp4') return route.fulfill({path:'docs/design/study-assets/motion-demo.mp4'});
                if (!['/first-visit-guide.js','/first-visit-paths.js','/artist-guide-clip.js'].includes(url.pathname)) return route.abort();
                let body = await fs.readFile('src/ui' + url.pathname, 'utf8');
                if (enabled && url.pathname === '/artist-guide-clip.js') body = body.replace('artistGuideClip = null',
                    'artistGuideClip = ' + JSON.stringify({src:'/fixture.mp4', artworkPath:path}));
                return route.fulfill({body,contentType:'text/javascript'});
            });
            await page.goto(origin);
            await page.getByRole('button',{name:'Start',exact:true}).waitFor();
            assert.equal(await page.getByRole('button',{name:'Watch video guide'}).count(),0);
            enabled = true;
            await page.getByRole('button',{name:'Skip',exact:true}).click();
            await page.reload();
            assert.equal(await page.getByRole('button',{name:'Start',exact:true}).count(),0);
            await page.getByText('How it works').click();
            const watch = page.getByRole('button',{name:'Watch video guide'});
            await watch.click();
            const dialog = page.getByRole('dialog');
            assert.deepEqual(await dialog.locator('a').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href'))),
                ['/profile','/upload','/gallery#all',path]);
            assert.ok(await dialog.locator('video').evaluate(v=>v.muted && v.paused && v.playsInline && v.controls));
            await dialog.getByRole('button',{name:'Create a profile'}).click();
            await page.keyboard.press('Escape');
            assert.equal(await page.getByRole('dialog').count(),0);
            assert.ok(await watch.evaluate(node=>node===document.activeElement));
            await watch.click();
            await dialog.getByRole('button',{name:'Close video'}).click();
            await page.close();
            console.log('Guide controls passed at ' + width + 'px');
        }
    } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
