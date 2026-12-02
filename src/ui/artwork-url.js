// Public artwork URLs — the single owner of both directions.
//
// The canonical identifier stays the composite `v41:<chain>:<artworkId>` that
// the projection uses. Only the address is shortened, and only on the product
// chain, where the chain segment tells a reader nothing. Legacy Ethereum
// Sepolia rows keep the explicit composite so a bare number is never ambiguous.
//
// This is a classic script, not a module, and it is loaded in <head> before
// artwork-card.js. Card markup is built during classic-script execution, which
// runs before deferred module scripts, so a module here would not be ready in
// time and links would disagree between surfaces.

(function () {
    'use strict';

    const CANONICAL_ARTWORK_CHAIN_ID = 84532;
    const COMPOSITE_PATTERN = /^v41:(\d+):(\d{1,78})$/i;
    const BARE_ID_PATTERN = /^\d{1,78}$/;
    const SHORT_PATH_PATTERN = /^\/artwork\/([^/?#]+)\/?$/;

    /** Public path for an artwork, short where that is unambiguous. */
    function artworkPath(rawId, artwork) {
        const id = String(rawId == null ? '' : rawId).trim();
        if (!id) return '';

        const composite = id.match(COMPOSITE_PATTERN);
        if (artwork && (Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address'))) {
            const addresses = [artwork.core_address, artwork.nft_address];
            if (!composite || composite[1] !== '84532' || !/^[1-9]\d*$/.test(composite[2]) || BigInt(composite[2]) >= 2n ** 256n ||
                addresses.some(value => typeof value !== 'string' || !/^0x[0-9a-f]{40}$/i.test(value) || /^0x0{40}$/i.test(value))) return '';
            const [core, nft] = addresses.map(value => value.toLowerCase());
            return core === nft ? '' : `/artwork/${composite[2]}?core_address=${core}&nft_address=${nft}`;
        }
        if (composite && Number(composite[1]) === CANONICAL_ARTWORK_CHAIN_ID) {
            return '/artwork/' + composite[2];
        }

        return '/artwork?id=' + encodeURIComponent(id);
    }

    /** Restore the composite identifier from whatever the URL carried. */
    function expandArtworkId(rawId) {
        const id = String(rawId == null ? '' : rawId).trim();
        return BARE_ID_PATTERN.test(id) ? 'v41:' + CANONICAL_ARTWORK_CHAIN_ID + ':' + id : id;
    }

    /**
     * The artwork this document is showing.
     *
     * /artwork/<id> is served by a server-side rewrite, so the browser URL keeps
     * the path and carries no query string at all. Reading only location.search
     * therefore finds nothing on exactly the URLs the product now links to.
     */
    function currentArtworkId(location) {
        const target = location || (typeof window !== 'undefined' ? window.location : null);
        if (!target) return '';

        const shortPath = String(target.pathname || '').match(SHORT_PATH_PATTERN);
        if (shortPath) {
            let segment = shortPath[1];
            try {
                segment = decodeURIComponent(segment);
            } catch (error) {
                // A malformed escape stays as written; validation happens downstream.
            }
            return expandArtworkId(segment);
        }

        const search = new URLSearchParams(String(target.search || ''));
        return expandArtworkId(search.get('id'));
    }

    function currentArtworkIssuer(location = window.location) {
        const search = new URLSearchParams(location?.search || '');
        if (!search.has('core_address') && !search.has('nft_address')) return null;
        const single = key => search.getAll(key).length === 1 ? search.get(key) : null;
        return { core_address: single('core_address'), nft_address: single('nft_address') };
    }

    function updateArtworkIndexing(publiclyVisible = true) {
        const socialUrl = document.getElementById('og-url');
        if (!socialUrl) return;
        const id = currentArtworkId();
        const indexable = publiclyVisible && !currentArtworkIssuer() && /^v41:(?:84532|11155111):[1-9]\d{0,77}$/.test(id);
        let link = document.querySelector('link[rel="canonical"]');
        let robots = document.querySelector('meta[data-artwork-robots]');
        if (!indexable) {
            link?.remove();
            socialUrl.removeAttribute('content');
            if (!robots) {
                robots = document.createElement('meta');
                robots.name = 'robots';
                robots.content = 'noindex';
                robots.setAttribute('data-artwork-robots', '');
                document.head.appendChild(robots);
            }
            return;
        }
        robots?.remove();
        if (!link) {
            link = document.createElement('link');
            link.rel = 'canonical';
            document.head.appendChild(link);
        }
        link.href = 'https://artsoulprotocol.com' + artworkPath(id);
        socialUrl.content = link.href;
    }

    const api = { artworkPath, expandArtworkId, currentArtworkId, currentArtworkIssuer, updateArtworkIndexing, CANONICAL_ARTWORK_CHAIN_ID };

    if (typeof window !== 'undefined') window.ArtSoulArtworkUrl = api;
    if (typeof document !== 'undefined' && document.currentScript?.hasAttribute('data-artwork-indexing')) {
        updateArtworkIndexing();
    }
})();
