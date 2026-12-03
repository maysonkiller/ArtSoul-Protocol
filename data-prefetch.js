/**
 * Start this page's own data request before the bundle exists.
 *
 * Measured on the apex with an iPhone viewport and a 6x CPU slowdown, which is
 * roughly a mid-range phone: the document is interactive at 674 ms, but the
 * modules only finish executing at 3276 ms, and the request for the page's
 * content is not issued until 3410 ms - because it waits for them. 136 script
 * files, 504 KB. The screen is blank for 2.7 seconds before even a skeleton,
 * and the first real content lands at 5.8 s.
 *
 * The network is idle for all of that. This file is a few hundred bytes of
 * classic script in <head>: it builds the exact request the page will make and
 * issues it now, so the fetch overlaps the module work instead of queueing
 * behind it.
 *
 * It is a head start, never a cache. Each response is handed to exactly one
 * consumer and then forgotten, so nothing here can serve stale data. If the
 * page asks for something else, or asks twice, or this file is absent, the
 * normal request happens exactly as before.
 */
(function () {
    'use strict';

    // This script is async. If the data client got here first it already owns
    // the page's reads; a speculative request would have no consumer.
    if (window.ArtSoulDB || window.ArtSoulPrefetch) return;

    var WALLET = /^0x[a-fA-F0-9]{40}$/;
    var store = new Map();

    // Addresses reach us in whatever case they were written - the URL carries
    // the checksummed form, the database row is lower case - and the two name
    // the same account. The key is folded so a head start is not thrown away
    // over capitalisation. Every other value here is already lower case or a
    // number.
    function key(path) {
        return String(path || '').toLowerCase();
    }

    window.ArtSoulPrefetch = {
        take: function (path) {
            var k = key(path);
            var pending = store.get(k);
            if (!pending) return null;
            store.delete(k);
            return pending;
        }
    };

    function start(path) {
        try {
            var pending = fetch(path, { method: 'GET', credentials: 'include' });
            // An unconsumed rejection must not reach the console: the page will
            // make its own request and report the failure itself.
            pending.catch(function () {});
            store.set(key(path), pending);
        } catch (error) {
            // No head start. The page still works.
        }
    }

    function read(name) {
        try {
            return localStorage.getItem(name);
        } catch (error) {
            return null;
        }
    }

    function profileWallet() {
        var viewing = '';
        try {
            viewing = new URLSearchParams(window.location.search).get('address') || '';
        } catch (error) {
            viewing = '';
        }
        if (WALLET.test(viewing)) return viewing;
        // Your own profile carries no address. The header cache already knows
        // which wallet this browser last had, and is the same source the first
        // paint trusts.
        var own = read('artsoul_wallet') || '';
        return WALLET.test(own) ? own : '';
    }

    function artworkId(path) {
        var cleanPrefix = '/artwork/';
        if (path.indexOf(cleanPrefix) === 0) {
            try {
                return decodeURIComponent(path.slice(cleanPrefix.length));
            } catch (error) {
                return '';
            }
        }

        if (path !== '/artwork') return '';
        try {
            return new URLSearchParams(window.location.search).get('id') || '';
        } catch (error) {
            return '';
        }
    }

    var path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';

    // Every page needs the public config before it can talk to storage.
    start('/api/public/config');

    if (path === '/profile') {
        var wallet = profileWallet();
        // Mirrors the opening gallery read in profile.jsx: created works, one
        // page, in that parameter order, because the key is the request string.
        //
        // A-79 bounded that first read to FIRST_GALLERY_PAGE. The number has to
        // match here or the head start is never taken and the page issues a
        // second request instead - a prefetch that misses is worse than none,
        // because it spends bandwidth during first paint and saves nothing. The
        // rest of the corpus is read after the frame and deliberately has no
        // head start: nothing is waiting on it.
        if (wallet) {
            start('/api/public/profile?address=' + encodeURIComponent(wallet));
            start('/api/public/artworks?creator=' + wallet + '&limit=24');
        }
    } else if (path === '/artwork' || path.indexOf('/artwork/') === 0) {
        // A qualified detail read needs its issuer. Let the artwork client
        // validate both addresses before it starts a request.
        var artworkQuery = new URLSearchParams(window.location.search);
        if (artworkQuery.has('core_address') || artworkQuery.has('nft_address')) return;
        var id = artworkId(path);
        // Short public URLs name Base Sepolia artworks; the consumer requests
        // the composite id. Both sides must use the same request key.
        if (/^\d{1,78}$/.test(id)) id = 'v41:84532:' + id;
        // Mirrors getPublicProjectionArtwork(): id first, then limit. Starting
        // this from the head overlaps the exact-artwork server cold path with
        // the page bundle instead of waiting for the bundle before dialing it.
        if (id) start('/api/public/artworks?id=' + encodeURIComponent(id) + '&limit=1');
    } else if (path === '/') {
        start('/api/public/artworks?limit=100');
    } else if (path === '/gallery') {
        if (new URLSearchParams(window.location.search).get('archive') === '1') return;
        start('/api/public/artworks?limit=200');
    }
})();
