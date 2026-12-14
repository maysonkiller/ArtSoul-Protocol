const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const pages = {
  'index.html': ['Art and auctions | ArtSoul', 'Discover original digital art, meet independent artists and follow their auctions.'],
  'gallery.html': ['Explore artworks | ArtSoul', 'Browse artworks by artist, auction status and availability. Open a work to see its history.'],
  'artwork.html': ['Artwork and auction | ArtSoul', 'See the artist, auction status and ownership history of this work. Check which actions are available now.'],
  'profile.html': ['Artist and collector profile | ArtSoul', 'Browse public artworks and collected NFTs. Connect your wallet to manage your own profile.'],
  'upload.html': ['Publish artwork | ArtSoul', 'Upload a work and prepare its auction. The NFT is issued after a successful auction settlement.'],
  'docs-protocol.html': ['How it works | ArtSoul', 'Learn how to publish art, prepare a collection draft, bid, settle an auction and resell an NFT.']
};
function tag(html, kind, name) {
    const match = [...html.matchAll(/<meta\b[^>]*>/g)].map(m => m[0]).find(x => x.includes(`${kind}="${name}"`));
    return match?.match(/content="([^"]*)"/)?.[1] || null;
}

test('the server-rendered OG and X metadata matches the current product on all six public pages', () => {
    for (const [page, [title, desc]] of Object.entries(pages)) {
        const html = fs.readFileSync(page, 'utf8');
        assert.deepEqual([...html.matchAll(/<title>(.*?)<\/title>/g)].map(match => match[1]), [title], page);
        assert.equal(tag(html, 'name', 'description'), desc, page);
        assert.equal(tag(html, 'property', 'og:title'), title, page);
        assert.equal(tag(html, 'property', 'og:description'), desc, page);
        assert.equal(tag(html, 'name', 'twitter:title'), title, page);
        assert.equal(tag(html, 'name', 'twitter:description'), desc, page);
        assert.doesNotMatch(html, /Discover digital art through auctions, collector conviction, and delayed minting/);
        assert.match(html, /property="og:image" content="https:\/\/artsoulprotocol\.com\/artsoul-social-preview-v2\.png"/);
        if (page === 'artwork.html') {
            assert.equal(tag(html, 'property', 'og:url'), null, 'the static shell must not give every artwork one shared URL');
            assert.match(html, /id="og-url" property="og:url"/);
        } else {
            assert.match(html, /property="og:url" content="https:\/\/artsoulprotocol\.com\//);
        }
    }
});

test('fragment-only gallery URL shares the gallery page, not a demo or obsolete title', () => {
    const gallery = fs.readFileSync('gallery.html', 'utf8');
    assert.match(gallery, /rel="canonical" href="https:\/\/artsoulprotocol\.com\/gallery"/);
    assert.equal(tag(gallery, 'property', 'og:url'), 'https://artsoulprotocol.com/gallery');
    assert.equal(tag(gallery, 'property', 'og:title'), pages['gallery.html'][0]);
});
