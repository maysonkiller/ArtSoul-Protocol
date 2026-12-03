import { React, createRoot } from './react-runtime.js';
import { ordinaryRelease, earlierRecord, reviewedPair } from '../ui/pilot-catalog.js';
import { CardGridSkeleton } from './loading-skeletons.jsx';
import { RegistrationRecords, sameGalleryRegistration } from '../features/discovery/registration-records.jsx';
import '../ui/components/artwork-player.js';
import { useAuctionExpiry } from '../features/auction/use-auction-expiry.js';
import '../../supabase-client.js';
import '../../supabase-auth.js';
import '../features/saved/saved-ui.js';

const { useState, useEffect, useMemo, useRef } = React;

        const GALLERY_TABS = [
            { id: 'all', label: 'All works' },
            { id: 'discover', label: 'Discovery' },
            { id: 'live_auctions', label: 'Auctions' },
            { id: 'nft', label: 'NFTs' },
            { id: 'marketplace', label: 'Marketplace' },
            { id: 'collections', label: 'Collections' }
        ];
        const GALLERY_TAB_ALIASES = {
            auctions: 'live_auctions'
        };
        // Display labels only; contract status and settlement rules are unchanged.
        const GALLERY_STATUS_LABELS = {
            auction: 'Live',
            awaiting_end: 'Bidding ended',
            settlement_pending: 'Awaiting payment',
            defaulted: 'Unsettled',
            defaulted_no_bids: 'No bids',
            ended_no_bids: 'No bids',
            for_sale: 'For sale',
            sold: 'Sold'
        };

        function getInitialGalleryTab() {
            const hash = (window.location.hash || '').replace('#', '');
            const tabId = GALLERY_TAB_ALIASES[hash] || hash;
            return GALLERY_TABS.some(tab => tab.id === tabId) ? tabId : 'all';
        }

        function GalleryPage() {
            const [theme, setTheme] = useState(() => window.ThemeSync?.getTheme() || 'classic');
            const [artworkCorpus, setArtworkCorpus] = useState(null);
            const [registrations, setRegistrations] = useState([]);
            const [loading, setLoading] = useState(true);
            const [loadError, setLoadError] = useState(false);
            const [failedMedia, setFailedMedia] = useState(() => new Map());
            const loadSequenceRef = useRef(0);
            const initialLoad = loading && artworkCorpus === null;
            const archive = ordinaryRelease() && new URLSearchParams(location.search).get('archive') === '1';

            // Filters
            const [activeTab, setActiveTab] = useState(getInitialGalleryTab);
            const [statusFilter, setStatusFilter] = useState('all');
            const [sortBy, setSortBy] = useState('discovery');
            const [minPrice, setMinPrice] = useState('');
            const [maxPrice, setMaxPrice] = useState('');
            const [searchQuery, setSearchQuery] = useState('');
            const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
            const [filtersOpen, setFiltersOpen] = useState(false);
            const galleryTabsRef = useRef(null);

            const isClassic = theme === 'classic';
            const isGlobalSearch = debouncedSearchQuery.trim() !== '';
            const collectionOverview = activeTab === 'collections' && !isGlobalSearch;
            const marketPending = artworkCorpus?.active_catalog?.market_activity_available === false && !collectionOverview &&
                (statusFilter === 'auction' || (!isGlobalSearch && ['live_auctions', 'marketplace'].includes(activeTab)));
            const isSearchPending = searchQuery.trim() !== debouncedSearchQuery.trim();
            const activeFilters = useMemo(() => ({
                activeTab,
                statusFilter,
                sortBy,
                minPrice,
                maxPrice,
                searchQuery: debouncedSearchQuery
            }), [activeTab, statusFilter, sortBy, minPrice, maxPrice, debouncedSearchQuery]);
            const auctionClock = useAuctionExpiry(artworkCorpus);
            const matchedArtworks = useMemo(
                () => applyPublicGalleryFilters(artworkCorpus, activeFilters),
                [artworkCorpus, activeFilters, auctionClock]
            );
            const filteredArtworks = matchedArtworks.filter(artwork =>
                !failedMedia.has(artwork.id) || failedMedia.get(artwork.id) !== previewUrl(artwork)
            );
            const failedPreviewCount = matchedArtworks.length - filteredArtworks.length;
            const candidateCards = filteredArtworks.filter(artwork => !window.ArtSoulArtworkCard?.isHidden?.(artwork));
            const rememberRegistrations = React.useCallback(page => {
                const byId = new Map((artworkCorpus || []).map(card => [card.id, card]));
                setRegistrations(previous => {
                    const matched = new Map();
                    for (const row of [...previous, ...page]) {
                        const card = byId.get(row.id);
                        if (card && sameGalleryRegistration(card, row)) matched.set(row.id, row);
                    }
                    return [...matched.values()];
                });
            }, [artworkCorpus]);

            function galleryArtworkHref(artwork) {
                const receipt = registrations.find(row => row.core_address === artworkCorpus?.receipt_catalog?.core_address &&
                    row.nft_address === artworkCorpus?.receipt_catalog?.nft_address && sameGalleryRegistration(artwork, row));
                if (ordinaryRelease()) {
                    const row = receipt || artwork;
                    return reviewedPair(row.core_address, row.nft_address) ? window.ArtSoulArtworkUrl.artworkPath(row.id, row) : '';
                }
                return receipt ? window.ArtSoulArtworkUrl.artworkPath(receipt.id, receipt) :
                    window.ArtSoulArtworkCard?.detailHref?.(artwork) || window.ArtSoulArtworkUrl.artworkPath(artwork.id, artwork);
            }

            const visibleGalleryCards = ordinaryRelease() ? candidateCards.filter(card =>
                (galleryArtworkHref(card) || '').includes('?core_address=') && !earlierRecord(card)) : candidateCards;

            const artworkNoun = visibleGalleryCards.length === 1 ? 'artwork' : 'artworks';

            function previewUrl(artwork) {
                return window.ArtSoulArtworkCard?.mediaUrl?.(artwork) || artwork.file_url;
            }

            function hideFailedPreview(artwork) {
                const url = previewUrl(artwork);
                setFailedMedia(previous => previous.get(artwork.id) === url ? previous : new Map(previous).set(artwork.id, url));
            }

            function selectGalleryTab(tabId) {
                setActiveTab(tabId);
                setStatusFilter('all');
                setSortBy('discovery');
                if (window.history?.replaceState) {
                    window.history.replaceState(null, '', `#${tabId}`);
                }
            }

            useEffect(() => {
                const syncTheme = (newTheme) => setTheme(newTheme);
                syncTheme(window.ThemeManager?.getTheme?.() || window.ThemeSync?.getTheme?.() || 'classic');
                const unsubscribe = window.ThemeManager?.addListener?.(syncTheme);
                window.setThemeReact = syncTheme;

                return () => {
                    unsubscribe?.();
                    if (window.setThemeReact === syncTheme) {
                        delete window.setThemeReact;
                    }
                };
            }, []);

            useEffect(() => {
                const handleHashChange = () => setActiveTab(getInitialGalleryTab());
                window.addEventListener('hashchange', handleHashChange);
                return () => window.removeEventListener('hashchange', handleHashChange);
            }, []);

            useEffect(() => {
                const row = galleryTabsRef.current;
                const selected = row?.querySelector('[aria-pressed="true"]');
                if (!selected || row.scrollWidth <= row.clientWidth) return;
                const bounds = row.getBoundingClientRect();
                const item = selected.getBoundingClientRect();
                // Reveal a bookmarked or newly selected category without moving
                // the page vertically or intercepting a touch gesture.
                if (item.left < bounds.left) row.scrollLeft += item.left - bounds.left;
                else if (item.right > bounds.right) row.scrollLeft += item.right - bounds.right;
            }, [activeTab, theme]);

            useEffect(() => {
                const debounceTimer = setTimeout(() => {
                    setDebouncedSearchQuery(searchQuery);
                }, 300);

                return () => clearTimeout(debounceTimer);
            }, [searchQuery]);

            useEffect(() => {
                loadArtworks();
                const refresh = () => { void loadArtworks(); };
                const onVisible = () => { if (document.visibilityState === 'visible' && (window.ArtSoulDB?.confirmedAuctionUpdates?.().length || window.ArtSoulDB?.confirmedResaleUpdates?.().length)) refresh(); };
                window.addEventListener('artsoul:auction-confirmed', refresh);
                window.addEventListener('artsoul:resale-confirmed', refresh);
                document.addEventListener('visibilitychange', onVisible);
                return () => {
                    window.removeEventListener('artsoul:auction-confirmed', refresh);
                    window.removeEventListener('artsoul:resale-confirmed', refresh);
                    document.removeEventListener('visibilitychange', onVisible);
                    loadSequenceRef.current++;
                };
            }, []);

            function sleep(ms) {
                return new Promise(resolve => setTimeout(resolve, ms));
            }

            async function waitForArtworkService(maxAttempts = 40, delay = 150) {
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                    if (typeof window.ArtworkService?.filterArtworks === 'function') {
                        return window.ArtworkService;
                    }
                    await sleep(delay);
                }
                return null;
            }

            async function waitForArtSoulDB(maxAttempts = 20, delay = 150) {
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                    if (typeof window.ArtSoulDB?.getPublicProjectionArtworks === 'function') {
                        return window.ArtSoulDB;
                    }
                    await sleep(delay);
                }
                return null;
            }

            function hasSafeMedia(artwork = {}) {
                const url = artwork.file_url || artwork.media_url || '';
                return Boolean(url) && (
                    typeof window.ArtSoulSecurity?.isValidStorageUrl !== 'function' ||
                    window.ArtSoulSecurity.isValidStorageUrl(url)
                );
            }

            function friendlyStatusLabel(status) {
                return GALLERY_STATUS_LABELS[status] || 'Not yet minted';
            }

            function categoryLabelForArtwork(artwork) {
                const categoryId = window.ArtSoulDiscovery?.galleryTabForArtwork?.(artwork) || 'discover';
                return GALLERY_TABS.find(tab => tab.id === categoryId)?.label || 'Discovery';
            }

            function prepareGalleryArtwork(artwork = {}) {
                const metadataMissing = artwork.source === 'v41_projection' && !hasSafeMedia(artwork);
                const presentationStatus = window.ArtSoulArtworkCard?.statusInfo?.(artwork);
                const price = parseFloat(window.ArtSoulArtworkCard?.cardSummary?.(artwork)?.value);
                return {
                    ...artwork,
                    file_url: artwork.file_url || artwork.media_url || '',
                    gallery_metadata_missing: metadataMissing,
                    gallery_status_label: presentationStatus?.label || friendlyStatusLabel(artwork.status),
                    gallery_price: Number.isFinite(price) ? price : null,
                    gallery_message: metadataMissing
                        ? 'This artwork is on-chain, but its media URL is unavailable.'
                        : ''
                };
            }

            function emptyStateForTab(tabId, hasFilters) {
                if (tabId === 'search') {
                    return {
                        title: 'No artworks match this search',
                        detail: 'Try another title, creator, or collection name.',
                        cta: false
                    };
                }

                if (hasFilters) {
                    return {
                        title: 'No public testnet artworks match this view',
                        detail: 'Adjust filters or explore another tab.',
                        cta: false
                    };
                }

                if (tabId === 'marketplace') {
                    return {
                        title: 'No resale listings yet',
                        detail: 'Collector resale listings will appear here after settled NFTs are listed.',
                        cta: false
                    };
                }

                if (tabId === 'nft') {
                    return {
                        title: 'No collected NFTs yet',
                        detail: 'Settled and minted artworks that are not listed for resale will appear here.',
                        cta: false
                    };
                }

                if (tabId === 'discover') {
                    return {
                        title: 'No artworks awaiting auction',
                        detail: 'Published artworks waiting to be auctioned or re-auctioned will appear here.',
                        cta: true
                    };
                }

                return {
                    title: 'Awaiting live testnet artworks',
                    detail: 'Published protocol artworks will appear here after processing.',
                    cta: true
                };
            }

            function applyPublicGalleryFilters(artworks, filters) {
                const {
                    activeTab,
                    statusFilter,
                    sortBy,
                    minPrice,
                    maxPrice,
                    searchQuery
                } = filters;
                const normalize = (value) => (value || '').toString().toLowerCase();
                const toNumber = (value) => {
                    const parsed = parseFloat(value);
                    return Number.isFinite(parsed) ? parsed : 0;
                };
                const toTimestamp = (value) => {
                    const timestamp = new Date(value || 0).getTime();
                    return Number.isFinite(timestamp) ? timestamp : 0;
                };

                let result = (Array.isArray(artworks) ? artworks : []).map(prepareGalleryArtwork);
                const globalSearch = searchQuery.trim() !== '';

                result = result.filter(artwork =>
                    artwork.moderation_hidden !== true &&
                    artwork.is_hidden !== true &&
                    artwork.is_blocked !== true &&
                    artwork.is_deleted !== true
                );
                result = result.filter(artwork => (
                    window.ArtSoulArtworkCard?.isRegistration?.(artwork) ||
                    (window.ArtSoulArtworkCard?.hasSafeMedia?.(artwork) ?? hasSafeMedia(artwork))
                ));
                if (!globalSearch && window.ArtSoulDiscovery?.filterForGalleryTab) {
                    result = window.ArtSoulDiscovery.filterForGalleryTab(result, activeTab);
                }
                if (statusFilter !== 'all') {
                    result = statusFilter === 'auction'
                        ? result.filter(artwork => window.ArtSoulDiscovery?.isLiveAuction?.(artwork))
                        : result.filter(artwork => normalize(artwork.status) === normalize(statusFilter));
                }

                if (minPrice !== '') {
                    const min = parseFloat(minPrice);
                    if (Number.isFinite(min)) {
                        result = result.filter(artwork => artwork.gallery_price !== null && artwork.gallery_price >= min);
                    }
                }

                if (maxPrice !== '') {
                    const max = parseFloat(maxPrice);
                    if (Number.isFinite(max)) {
                        result = result.filter(artwork => artwork.gallery_price !== null && artwork.gallery_price <= max);
                    }
                }

                if (searchQuery.trim() !== '') {
                    if (window.ArtSoulDiscovery?.searchArtworks) {
                        result = window.ArtSoulDiscovery.searchArtworks(result, searchQuery);
                    } else {
                        const query = normalize(searchQuery.trim());
                        result = result.filter(artwork =>
                            [
                                artwork.title,
                                artwork.description,
                                artwork.creator,
                                artwork.creator_id,
                                artwork.creator_name,
                                artwork.creator_username,
                                artwork.collection_name,
                                artwork.collection?.name,
                                artwork.collection_title,
                                artwork.artwork_id,
                                artwork.auction_id
                            ].some(value => normalize(value).includes(query))
                        );
                    }
                }

                if (!globalSearch && (sortBy === 'price_high' || sortBy === 'price_low')) {
                    result.sort((a, b) => {
                        if (a.gallery_price === b.gallery_price) return 0;
                        if (a.gallery_price === null) return 1;
                        if (b.gallery_price === null) return -1;
                        return sortBy === 'price_low' ? a.gallery_price - b.gallery_price : b.gallery_price - a.gallery_price;
                    });
                } else if (window.ArtSoulDiscovery?.sortArtworks) {
                    result = window.ArtSoulDiscovery.sortArtworks(result, globalSearch ? 'discovery' : sortBy);
                } else if (sortBy === 'newest') {
                    result.sort((a, b) => toTimestamp(b.created_at) - toTimestamp(a.created_at));
                } else if (sortBy === 'oldest') {
                    result.sort((a, b) => toTimestamp(a.created_at) - toTimestamp(b.created_at));
                } else if (sortBy === 'ai_value') {
                    result.sort((a, b) =>
                        toNumber(b.system_value ?? b.ai_value) - toNumber(a.system_value ?? a.ai_value)
                    );
                }

                return result.slice(0, 200);
            }

            async function loadArtworks() {
                const loadId = ++loadSequenceRef.current;

                try {
                    setLoading(true);
                    const db = await waitForArtSoulDB();
                    let data = [];

                    if (!db) {
                        throw new Error('Artwork data source is not ready');
                    }

                    data = await db.getPublicProjectionArtworks(archive ? { view: 'archive', limit: 200 } : { limit: 200 }, true);

                    if (loadId !== loadSequenceRef.current) {
                        return;
                    }

                    setArtworkCorpus(data || []);
                    setLoadError(false);
                    setLoading(false);
                } catch (error) {
                    if (loadId !== loadSequenceRef.current) {
                        return;
                    }
                    console.error('Error loading artworks:', error);
                    setLoadError(true);
                    setLoading(false);
                }
            }

            function clearFilters() {
                setStatusFilter('all');
                setSortBy('discovery');
                setMinPrice('');
                setMaxPrice('');
                setSearchQuery('');
            }

            function hasActiveFilters() {
                return statusFilter !== 'all' ||
                    minPrice !== '' ||
                    maxPrice !== '' ||
                    searchQuery.trim() !== '';
            }

            const pilot = ordinaryRelease();
            if (archive) {
                const records = (artworkCorpus || []).filter(earlierRecord);
                return <section><h1>Earlier catalog</h1><p>View-only artwork records.</p><a href="/gallery#all">Return to gallery</a>
                    {loading || loadError || !records.length ? <p role="status">{loading ? 'Loading…' :
                        loadError ? 'Archive temporarily unavailable.' : 'No verified earlier records in this catalog page.'}</p> :
                        <ul>{records.map(row => <li key={row.id}><a href={window.ArtSoulArtworkUrl.artworkPath(row.id, row)}>
                            {row.title || 'Artwork #' + row.artwork_id}</a></li>)}</ul>}
                </section>;
            }
            return (
                <>
                        {pilot && !loading && !artworkCorpus?.active_catalog && !reviewedPair(artworkCorpus?.receipt_catalog?.core_address, artworkCorpus?.receipt_catalog?.nft_address) &&
                            <p role="status">The registration catalog is temporarily unavailable.</p>}
                        {pilot && <a href="/gallery?archive=1">Earlier catalog · View only</a>}
                        <div data-visit-slot="gallery-filter" hidden />
                        {artworkCorpus?.receipt_catalog && (!pilot || reviewedPair(artworkCorpus.receipt_catalog.core_address, artworkCorpus.receipt_catalog.nft_address)) && activeTab === 'all' && !hasActiveFilters() && sortBy === 'discovery' &&
                            <RegistrationRecords issuer={artworkCorpus.receipt_catalog} galleryCards={candidateCards} onRegistrations={rememberRegistrations} />}
                        {/* Filters */}
                        <div className="gallery-filter-panel rounded-xl">
                            <div className="gallery-tab-row" ref={galleryTabsRef} role="group" aria-label="Artwork categories">
                                {GALLERY_TABS.map(tab => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        aria-pressed={activeTab === tab.id}
                                        onClick={() => selectGalleryTab(tab.id)}
                                        className={`gallery-tab rounded-lg text-sm font-medium ${
                                            activeTab === tab.id
                                                ? 'btn-main'
                                                : 'btn-secondary'
                                        }`}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </div>
                            <div className="gallery-control-grid">
                                {/* A local gallery filter stays distinct from the complete server search. */}
                                <div className="gallery-search-controls">
                                <input
                                    type="text"
                                    placeholder="Filter this gallery…"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    autoFocus={false}
                                    autoComplete="off"
                                    aria-label="Filter artworks loaded in this gallery"
                                    className="gallery-search-input rounded-lg"
                                />
                                <button type="button" className="gallery-search-all" title="Find more art or artists" onClick={() => window.dispatchEvent(new CustomEvent('artsoul:open-search', { detail: { query: searchQuery } }))}>Search ArtSoul</button>
                                </div>

                                {/* Status Filter */}
                                {!collectionOverview && <>
                                <select
                                    value={statusFilter}
                                    onChange={(e) => setStatusFilter(e.target.value)}
                                    aria-label="Filter artworks by status"
                                    data-artsoul-value={statusFilter}
                                    className="gallery-filter-select"
                                >
                                    <option value="all">All statuses</option>
                                    <option value="draft">Draft</option>
                                    <option value="auction">Live</option>
                                    <option value="sold">Sold</option>
                                </select>

                                {/* Sort */}
                                <select
                                    value={isGlobalSearch ? 'discovery' : sortBy}
                                    onChange={(e) => setSortBy(e.target.value)}
                                    disabled={searchQuery.trim() !== ''}
                                    aria-label="Sort artworks"
                                    data-artsoul-value={isGlobalSearch ? 'discovery' : sortBy}
                                    title={searchQuery.trim() !== '' ? 'Search results use Discovery Rank' : 'Sort artworks'}
                                    className="gallery-filter-select"
                                >
                                    <option value="discovery">Discovery Rank</option>
                                    <option value="newest">Newest First</option>
                                    <option value="oldest">Oldest First</option>
                                    <option value="price_high">Price: High to Low</option>
                                    <option value="price_low">Price: Low to High</option>
                                    <option value="ai_value">Guidance Score: High to Low</option>
                                    <option value="most_voted">Most Voted</option>
                                    <option value="would_buy">Would Buy Signals</option>
                                    <option value="watching">Watching</option>
                                    <option value="ending_soon">Ending Soon</option>
                                    <option value="highest_bid">Highest Bid</option>
                                    <option value="trust">Trust Weight</option>
                                </select>

                                {/* Clear Filters */}
                                <div className="gallery-filter-actions">
                                    <button
                                        type="button"
                                        aria-expanded={filtersOpen}
                                        aria-controls={filtersOpen ? 'gallery-price-filters' : undefined}
                                        onClick={() => setFiltersOpen(open => !open)}
                                        className="btn-secondary"
                                    >
                                        {filtersOpen ? 'Hide price range' : 'Price range'}
                                    </button>
                                    <button
                                        onClick={clearFilters}
                                        className="btn-secondary"
                                    >
                                        Clear filters
                                    </button>
                                </div>
                                </>}
                            </div>

                            {!collectionOverview && <>
                            {/* Price Range */}
                            {filtersOpen && (
                                <div id="gallery-price-filters" className="gallery-price-grid">
                                    <input
                                        type="number"
                                        step="0.01"
                                        placeholder="Min Price (ETH)"
                                        aria-label="Minimum artwork price in ETH"
                                        value={minPrice}
                                        onChange={(e) => setMinPrice(e.target.value)}
                                        className="gallery-price-input rounded-lg"
                                    />
                                    <input
                                        type="number"
                                        step="0.01"
                                        placeholder="Max Price (ETH)"
                                        aria-label="Maximum artwork price in ETH"
                                        value={maxPrice}
                                        onChange={(e) => setMaxPrice(e.target.value)}
                                        className="gallery-price-input rounded-lg"
                                    />
                                </div>
                            )}

                            {/* B18-V5: concise meaning, not a second ranking engine. */}
                            <details className="gallery-signal-help">
                                <summary>What do Discovery Rank and signals mean?</summary>
                                <div className="gallery-signal-help-content">
                                    <dl>
                                        <div><dt>Discovery Rank</dt><dd>Shows community interest and public auction history. It does not determine a winner or sale price.</dd></div>
                                        <div><dt>Would Buy</dt><dd>An expression of interest, not a bid, offer or payment.</dd></div>
                                        <div><dt>Watching</dt><dd>A signal that someone is following an artwork. It does not guarantee a purchase.</dd></div>
                                        <div><dt>Trust</dt><dd>Changes discovery visibility only, never ownership, price, floor or royalties.</dd></div>
                                        <div><dt>Floor</dt><dd>Exists only after a successful primary auction settlement, not when artwork is published.</dd></div>
                                    </dl>
                                    <p>
                                        <a href="/docs-protocol#trust-community">Community signals</a>
                                        <span aria-hidden="true"> / </span>
                                        <a href="/docs-protocol#discovery">Ranking</a>
                                        <span aria-hidden="true"> / </span>
                                        <a href="/docs-protocol#settlement">Settlement</a>
                                    </p>
                                </div>
                            </details>

                            {/* Results Count */}
                            <div className="mt-4 text-sm opacity-70" aria-live="polite">
                                {initialLoad
                                    ? 'Loading artworks...'
                                    : loadError
                                    ? 'Artwork updates are temporarily unavailable.'
                                    : marketPending
                                    ? 'Current market activity is still being verified.'
                                    : isSearchPending
                                    ? 'Filtering loaded artworks...'
                                    : isGlobalSearch
                                    ? `Showing ${visibleGalleryCards.length} loaded ${artworkNoun} for “${debouncedSearchQuery.trim()}”. Filtering loaded artworks. Use the header search for all art and artist profiles.`
                                    : `Showing ${visibleGalleryCards.length} ${artworkNoun} in ${GALLERY_TABS.find(tab => tab.id === activeTab)?.label || 'Discover'}`}
                            </div>
                            </>}
                        </div>

                        <div data-visit-slot="gallery-results" hidden />
                        {/* Gallery Grid */}
                        {collectionOverview ? (
                            <div className="gallery-empty-state">
                                <h2>Collections are not live yet</h2>
                                <p>Collection publishing is in development. You can save a draft in the builder.</p>
                                <p><a className="inline-block mt-4 underline" href="/collection-builder">Prepare a collection draft</a></p>
                                <p><a className="inline-block mt-4 underline" href="/docs-protocol#collection-verification">How collection verification works</a></p>
                            </div>
                        ) : <>
                        {failedPreviewCount > 0 && (
                            <div className="home-protocol-section mb-4" role="status">
                                <p>{failedPreviewCount === 1 ? '1 artwork preview could not load.' : `${failedPreviewCount} artwork previews could not load.`}</p>
                                <button type="button" className="btn-secondary mt-4" onClick={() => setFailedMedia(new Map())}>Retry previews</button>
                            </div>
                        )}
                        {loadError && (
                            <div className="home-protocol-section mb-4" role="status">
                                <p>{artworkCorpus !== null
                                    ? 'Unable to refresh artworks. Showing the last loaded results.'
                                    : 'Artworks are temporarily unavailable. Please retry.'}</p>
                                <button type="button" className="btn-secondary mt-4" disabled={loading} onClick={loadArtworks}>
                                    {loading ? 'Checking…' : 'Retry'}
                                </button>
                            </div>
                        )}
                        {initialLoad ? (
                            <CardGridSkeleton className="gallery-results-grid" />
                        ) : marketPending ? <div className="gallery-empty-state">
                            <h2>{activeTab === 'marketplace' ? 'Resale listings' : 'Live auctions'}</h2>
                            <p>The catalog has verified artwork registrations. Live bidding and listing updates are currently unavailable here.</p>
                            <a className="inline-block mt-4 underline" href="/gallery#all" onClick={() => { setActiveTab('all'); setStatusFilter('all'); }}>View all works</a>
                        </div> : (loadError || failedPreviewCount > 0) && visibleGalleryCards.length === 0 ? null
                        : visibleGalleryCards.length === 0 ? (
                            <div className="gallery-empty-state">
                                {(() => {
                                    const emptyState = emptyStateForTab(isGlobalSearch ? 'search' : activeTab, hasActiveFilters());
                                    return (
                                        <>
                                            <h2>{emptyState.title}</h2>
                                            <p>{emptyState.detail}</p>
                                            {emptyState.cta && (
                                    <button
                                        onClick={() => window.location.href = '/upload'}
                                        className="btn-main mt-6"
                                    >
                                        Publish Artwork
                                    </button>
                                )}
                                        </>
                                    );
                                })()}
                            </div>
                        ) : (
                            <div className="gallery-results-grid">
                                {visibleGalleryCards
                                    .map(artwork => {
                                    const SharedArtworkCard = window.ArtSoulArtworkCard?.ReactCard;
                                    if (SharedArtworkCard) {
                                        // TODO: Add a "Make an offer" action to NFT cards here once
                                        // contract-level offers are supported.
                                        return (
                                            <SharedArtworkCard
                                                key={artwork.id}
                                                artwork={artwork}
                                                minimal={true}
                                                surface="gallery"
                                                onMediaUnavailable={hideFailedPreview}
                                                href={galleryArtworkHref(artwork)}
                                                actions={isGlobalSearch ? (
                                                    <span
                                                        className="inline-flex rounded-full px-2 py-1 text-xs font-semibold uppercase tracking-wide"
                                                        style={{
                                                            color: 'var(--c-accent)',
                                                            border: '1px solid var(--c-border-soft)',
                                                            background: 'var(--c-surface-muted)'
                                                        }}
                                                    >
                                                        {categoryLabelForArtwork(artwork)}
                                                    </span>
                                                ) : null}
                                            />
                                        );
                                    }
                                    return (
                                    <div
                                        key={artwork.id}
                                        onClick={() => window.location.href = galleryArtworkHref(artwork)}
                                        className="rounded-xl overflow-hidden cursor-pointer transition-all hover:scale-105 flex flex-col h-full"
                                        style={{
                                            background: isClassic ? 'rgba(232, 227, 213, 0.03)' : 'rgba(var(--c-accent-rgb), 0.05)',
                                            border: isClassic ? '1px solid var(--c-accent)' : '1px solid rgba(var(--c-accent-rgb), 0.3)',
                                            boxShadow: isClassic ? 'none' : '0 0 15px rgba(var(--c-accent-rgb), 0.1)'
                                        }}
                                        onMouseEnter={(e) => {
                                            if (!isClassic) {
                                                e.currentTarget.style.borderColor = 'var(--c-accent-2)';
                                                e.currentTarget.style.boxShadow = '0 0 30px rgba(var(--c-accent-2-rgb), 0.4)';
                                            } else {
                                                e.currentTarget.style.borderColor = 'var(--c-accent)';
                                            }
                                        }}
                                        onMouseLeave={(e) => {
                                            if (!isClassic) {
                                                e.currentTarget.style.borderColor = 'rgba(var(--c-accent-rgb), 0.3)';
                                                e.currentTarget.style.boxShadow = '0 0 15px rgba(var(--c-accent-rgb), 0.1)';
                                            } else {
                                                e.currentTarget.style.borderColor = 'var(--c-accent)';
                                            }
                                        }}
                                    >
                                        {isGlobalSearch && (
                                            <div
                                                className="px-3 py-2 text-xs font-semibold uppercase tracking-wide"
                                                style={{
                                                    color: 'var(--c-accent)',
                                                    borderBottom: '1px solid var(--c-border-soft)',
                                                    background: 'var(--c-surface-muted)'
                                                }}
                                            >
                                                {categoryLabelForArtwork(artwork)}
                                            </div>
                                        )}
                                        {/* Image */}
                                        <div className="aspect-square overflow-hidden bg-black relative">
                                            {artwork.file_url && hasSafeMedia(artwork) ? (
                                                <>
                                                    {/* Video Preview */}
                                                    {(() => {
                                                        const fileType = artwork.file_type?.toLowerCase() || '';
                                                        const url = artwork.file_url?.toLowerCase() || '';
                                                        const isVideo = fileType === 'video' ||
                                                                       ['mp4', 'webm', 'mov'].includes(fileType) ||
                                                                       (!fileType && (url.includes('.mp4') || url.includes('.webm') || url.includes('.mov')));
                                                        return isVideo;
                                                    })() ? (
                                                        <artsoul-media-player key={artwork.file_url}>
                                                            <video
                                                                src={window.ArtSoulArtworkCard?.videoPreviewSource?.(artwork.file_url) || artwork.file_url}
                                                                onError={event => {
                                                                    if (!window.ArtSoulArtworkCard?.retryVideoPreview?.(event.currentTarget, artwork.file_url)) hideFailedPreview(artwork);
                                                                }}
                                                                className="w-full h-full object-contain"
                                                                preload="metadata"
                                                                muted
                                                                playsInline
                                                                onPlay={(e) => window.ArtSoulArtworkCard?.startVideoFromPreview?.(e.currentTarget, artwork.file_url)}
                                                                onClick={(e) => e.stopPropagation()}
                                                                style={{position: 'relative', zIndex: 10}}
                                                            />
                                                        </artsoul-media-player>
                                                    ) : (() => {
                                                        const fileType = artwork.file_type?.toLowerCase() || '';
                                                        const url = artwork.file_url?.toLowerCase() || '';
                                                        const isAudio = fileType === 'audio' || fileType === 'music' ||
                                                                       ['mp3', 'wav', 'ogg'].includes(fileType) ||
                                                                       (!fileType && (url.includes('.mp3') || url.includes('.wav') || url.includes('.ogg')));
                                                        return isAudio;
                                                    })() ? (
                                                        <div className={`w-full h-full flex flex-col items-center justify-center ${isClassic ? 'bg-gray-800' : 'bg-gradient-to-br from-purple-900/30 to-cyan-900/30'}`} style={{position: 'relative'}}>
                                                            <img
                                                                id={`music-logo-${artwork.id}`}
                                                                src="/brand/artsoul-audio-cover-384.webp"
                                                                alt="Music"
                                                                loading="lazy"
                                                                decoding="async"
                                                                style={{
                                                                    width: '50%',
                                                                    height: '50%',
                                                                    objectFit: 'contain',
                                                                    animation: 'spin 3s linear infinite',
                                                                    animationPlayState: 'paused',
                                                                    marginBottom: '1rem'
                                                                }}
                                                            />
                                                            <artsoul-media-player key={artwork.file_url}>
                                                            <audio
                                                                src={artwork.file_url}
                                                                preload="none"
                                                                onError={() => hideFailedPreview(artwork)}
                                                                crossOrigin="anonymous"
                                                                onClick={(e) => e.stopPropagation()}
                                                                onTouchStart={(e) => e.stopPropagation()}
                                                                onPlay={(e) => {
                                                                    const logo = document.getElementById(`music-logo-${artwork.id}`);
                                                                    if (logo) logo.style.animationPlayState = 'running';
                                                                }}
                                                                onPause={(e) => {
                                                                    const logo = document.getElementById(`music-logo-${artwork.id}`);
                                                                    if (logo) logo.style.animationPlayState = 'paused';
                                                                }}
                                                                onEnded={(e) => {
                                                                    const logo = document.getElementById(`music-logo-${artwork.id}`);
                                                                    if (logo) logo.style.animationPlayState = 'paused';
                                                                }}
                                                                style={{width: '90%', maxWidth: '300px'}}
                                                            />
                                                            </artsoul-media-player>
                                                        </div>
                                                    ) : (
                                                        <img
                                                            src={artwork.file_url}
                                                            onError={() => hideFailedPreview(artwork)}
                                                            alt={window.ArtSoulSecurity?.sanitizeText(artwork.title) || 'Artwork'}
                                                            className="w-full h-full object-contain"
                                                            loading="lazy"
                                                            decoding="async"
                                                        />
                                                    )}
                                                </>
                                            ) : (
                                                <div className="w-full h-full flex flex-col items-center justify-center text-center p-4" style={{
                                                    background: isClassic ? 'rgba(232, 227, 213, 0.05)' : 'linear-gradient(135deg, rgba(var(--c-accent-2-rgb), 0.2), rgba(var(--c-accent-rgb), 0.2))'
                                                }}>
                                                    <div className="text-sm uppercase tracking-wide opacity-50 mb-2">On-chain</div>
                                                    <div className="text-lg opacity-70">Metadata unavailable</div>
                                                    <div className="text-xs opacity-40 mt-3">Artwork #{artwork.artwork_id || artwork.blockchain_id || 'unknown'}</div>
                                                </div>
                                            )}
                                        </div>

                                        {/* Info */}
                                        <div className="p-4 flex flex-col flex-1">
                                            <h3 className="font-bold text-lg mb-2 truncate" style={{
                                                color: isClassic ? 'var(--c-accent)' : 'var(--c-accent)'
                                            }}>{artwork.title}</h3>
                                            <p className="text-sm opacity-70 mb-3 line-clamp-2" style={{minHeight: '2.5rem'}}>{artwork.description}</p>

                                            {/* Status Badge */}
                                            <div className="flex items-center justify-between mb-3">
                                                <span className="px-2 py-1 rounded text-xs font-medium" style={{
                                                    background: artwork.gallery_metadata_missing
                                                        ? 'rgba(var(--c-accent-rgb), 0.12)'
                                                        : artwork.status === 'auction'
                                                        ? 'rgba(var(--c-accent-rgb), 0.2)'
                                                        : artwork.status === 'sold'
                                                        ? 'rgba(var(--c-accent-2-rgb), 0.18)'
                                                        : 'rgba(var(--c-accent-3-rgb), 0.18)',
                                                    color: artwork.gallery_metadata_missing
                                                        ? 'var(--c-accent)'
                                                        : artwork.status === 'auction'
                                                        ? 'var(--c-accent)'
                                                        : artwork.status === 'sold'
                                                        ? 'var(--c-accent-2)'
                                                        : 'var(--c-accent-3)',
                                                    border: `1px solid ${artwork.gallery_metadata_missing
                                                        ? 'rgba(var(--c-accent-rgb), 0.5)'
                                                        : artwork.status === 'auction'
                                                        ? 'var(--c-accent)'
                                                        : artwork.status === 'sold'
                                                        ? 'var(--c-accent-2)'
                                                        : 'var(--c-accent-3)'}`
                                                }}>
                                                    {artwork.gallery_status_label}
                                                </span>
                                            </div>
                                            {artwork.gallery_message && (
                                                <p className="text-xs opacity-60 mb-3">{artwork.gallery_message}</p>
                                            )}

                                            {/* Values */}
                                            <div className="space-y-1 text-sm">
                                                <div className="flex justify-between">
                                                    <span className="opacity-70">Creator:</span>
                                                    <span className="font-bold">{artwork.creator_value || '0'} ETH</span>
                                                </div>
                                                {artwork.system_value && (
                                                    <div className="flex justify-between">
                                                        <span className="opacity-70">Guidance:</span>
                                                        <span className="font-bold" style={{
                                                            color: isClassic ? 'var(--c-accent)' : 'var(--c-accent)'
                                                        }}>{artwork.system_value} ETH</span>
                                                    </div>
                                                )}
                                                <div className="flex justify-between">
                                                    <span className="opacity-70">Votes:</span>
                                                    <span className="font-medium">{artwork.vote_count || 0}</span>
                                                </div>
                                                <div className="flex justify-between">
                                                    <span className="opacity-70">Would Buy:</span>
                                                    <span className="font-medium">{window.ArtSoulDiscovery?.getSocialSignals?.(artwork)?.wouldBuy || 0}</span>
                                                </div>
                                                <div className="flex justify-between">
                                                    <span className="opacity-70">Watching:</span>
                                                    <span className="font-medium">{window.ArtSoulDiscovery?.getSocialSignals?.(artwork)?.watching || 0}</span>
                                                </div>
                                                <div className="flex justify-between">
                                                    <span className="opacity-70">Trust:</span>
                                                    <span className="font-medium">{window.ArtSoulDiscovery?.normalizeArtwork?.(artwork)?.trust_score || 45}</span>
                                                </div>
                                            </div>

                                            {/* Creator */}
                                            <div className="mt-auto pt-3" style={{
                                                borderTop: isClassic ? '1px solid rgba(var(--c-accent-rgb), 0.3)' : '1px solid rgba(var(--c-accent-rgb), 0.2)'
                                            }}>
                                                <div className="text-xs opacity-50">
                                                    {artwork.creator_id?.slice(0, 6)}...{artwork.creator_id?.slice(-4)}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    );
                                })}
                            </div>
                        )}
                        </>}
                </>
            );
        }

        createRoot(document.getElementById('app')).render(<GalleryPage />);
