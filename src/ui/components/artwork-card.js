(function () {
    'use strict';

    const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
    const RECENT_PENDING_MS = 30 * 60 * 1000;
    const countdownListeners = new Set();
    let countdownTimerId = null;

    function normalize(value) {
        return (value || '').toString().trim().toLowerCase();
    }

    function toNumber(value, fallback = 0) {
        const parsed = parseFloat(value);
        return Number.isFinite(parsed) ? parsed : fallback;
    }

    // B-11: the same clock margin the artwork page waits out before it offers to
    // close an expired settlement. A card must not call a window closed that the
    // page would still offer to pay into, or the reverse. Pinned equal by test.
    const SETTLEMENT_CLOCK_MARGIN_MS = 60 * 1000;

    function toTimestamp(value) {
        if (!value) return 0;
        if (typeof value === 'number') return value > 9999999999 ? value : value * 1000;
        const parsed = new Date(value).getTime();
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function shortId(value) {
        const text = (value || '').toString();
        return text.length > 16 ? `${text.slice(0, 8)}...${text.slice(-6)}` : text;
    }

    // Canon doc 05: compact preview cards stay creator-focused. The public
    // projection enriches creator_name with the creator's public profile
    // nickname (one batched server-side lookup); a valid address always
    // falls back to its shortened form, never to "Unknown creator".
    function creatorLabel(artwork = {}) {
        const displayName = artwork.creator_name || artwork.creator_username || artwork.artist_name;
        const address = artwork.creator || artwork.creator_id || artwork.artist_address;
        return String(displayName || shortId(address) || 'Unknown creator');
    }

    // Build the same small decorative elements for the DOM homepage and React cards.
    function cardElement(tag, props, ...children) {
        const el = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (key === 'className') el.className = value;
            else if (key === 'style') Object.entries(value).forEach(([name, length]) => el.style.setProperty(name, length));
            else if (key !== 'key') el.setAttribute(key, value);
        }
        for (const child of children) {
            if (typeof child === 'string') el.textContent = child;
            else if (child) el.appendChild(child);
        }
        return el;
    }

    function creatorMark(h, artwork) {
        return artwork.source === 'v41_projection' && artwork.creator_name && artwork.creator_identity_verified === true
            ? h('span', {className: 'artsoul-card-identity-check', role: 'img', 'aria-label': 'Verified profile identity',
                title: 'Verified profile identity'}, '✓') : null;
    }

    function officialMark(h, artwork, aura) {
        if (artwork.minted !== true || aura?.kind !== 'platform' || artwork.aura_kind !== 'platform') return null;
        const label = 'Official ArtSoul NFT';
        return h('img', {className: 'artsoul-official-nft', src: '/favicon.jpg', alt: label, title: label});
    }

    function founderMark(h, aura) {
        if (aura?.kind !== 'founder') return null;
        return h('span', {className: 'artsoul-founder-label', title: aura.label}, 'Founder');
    }

    function decorateIdentity(title, creator, artwork, aura) {
        const official = officialMark(cardElement, artwork, aura);
        const check = creatorMark(cardElement, artwork);
        for (const [line, ...marks] of [[title, official], [creator, check, founderMark(cardElement, aura)]]) {
            const visible = marks.filter(Boolean);
            if (visible.length) line.replaceChildren(cardElement('span', {className:'artsoul-identity-name'}, line.textContent), ...visible);
        }
    }

    function identityKeys(artwork = {}) {
        const keys = new Set();
        [
            artwork.id,
            artwork.canonical_v41_id,
            artwork.pending_id,
            artwork.register_tx_hash,
            artwork.transaction_hash,
            artwork.tx_hash
        ].filter(Boolean).forEach(value => keys.add(normalize(value)));

        const chainId = artwork.chain_id || artwork.chainId;
        const artworkId = artwork.artwork_id || artwork.artworkId || artwork.blockchain_id;
        if (chainId && artworkId) keys.add(`v41:${chainId}:${artworkId}`.toLowerCase());
        return [...keys].filter(Boolean);
    }

    function isHidden(artwork) {
        return artwork?.moderation_hidden === true ||
            artwork?.is_hidden === true ||
            artwork?.is_blocked === true ||
            artwork?.is_deleted === true;
    }

    function mediaCandidates(artwork = {}) {
        return [artwork.animation_url, artwork.file_url, artwork.media_url, artwork.image, artwork.image_url]
            .filter(Boolean)
            .map(String);
    }

    function mediaTypeFromUrl(value = '') {
        const [path, query = ''] = normalize(value).split('#', 1)[0].split('?');
        const filename = /(?:^|&)(?:filename|download)=([^&]+)/.exec(query)?.[1];
        for (const name of [path, filename]) {
            if (/\.(mp4|webm|mov|avi|mkv)$/.test(name)) return 'video';
            if (/\.(mp3|wav|ogg|aac|m4a|flac)$/.test(name)) return 'audio';
            if (/\.gif$/.test(name)) return 'gif';
            if (/\.(jpg|jpeg|png|webp|avif|svg)$/.test(name)) return 'image';
        }
        return '';
    }

    function mediaType(artwork = {}) {
        const explicitTypes = [artwork.file_type, artwork.media_type, artwork.mime_type]
            .filter(Boolean)
            .map(normalize);
        const urlTypes = mediaCandidates(artwork).map(mediaTypeFromUrl);
        if (explicitTypes.some(type => type.includes('video') || ['mp4', 'webm', 'mov', 'avi', 'mkv'].includes(type)) || urlTypes.includes('video')) return 'video';
        if (explicitTypes.some(type => type.includes('audio') || type === 'music' || ['mp3', 'wav', 'ogg', 'aac', 'm4a', 'flac'].includes(type)) || urlTypes.includes('audio')) return 'audio';
        if (explicitTypes.some(type => type.includes('gif')) || urlTypes.includes('gif')) return 'gif';
        if (explicitTypes.some(type => type.includes('image') || ['jpg', 'jpeg', 'png', 'webp', 'avif', 'svg'].includes(type)) || urlTypes.includes('image')) return 'image';
        return 'unknown';
    }

    function mediaUrl(artwork = {}) {
        const type = mediaType(artwork);
        const candidates = mediaCandidates(artwork);
        if (type === 'video' || type === 'audio') {
            return candidates.find(candidate => mediaTypeFromUrl(candidate) === type) ||
                artwork.file_url || artwork.media_url || artwork.animation_url || candidates[0] || '';
        }
        if (type === 'image' || type === 'gif') {
            return candidates.find(candidate => mediaTypeFromUrl(candidate) === type) ||
                artwork.image || artwork.image_url || artwork.file_url || artwork.media_url || artwork.animation_url || '';
        }
        return artwork.file_url || artwork.media_url || artwork.animation_url || artwork.image || artwork.image_url || '';
    }

    function posterUrl(artwork = {}) {
        const media = normalize(mediaUrl(artwork));
        const candidate = artwork.poster_url || artwork.thumbnail_url || artwork.preview_image || artwork.image || artwork.image_url || '';
        return candidate && normalize(candidate) !== media ? candidate : '';
    }

    // Cards were requesting the original upload, which is what made them sit
    // dark for seconds. The sizing itself lives in supabase-client.js as
    // ArtSoulSecurity.storageRenderUrl, shared with the avatar surfaces because
    // it is the same defect. 600 px covers a card at two mobile columns on a
    // 3x screen; measured, a 1668 KB PNG comes back as 68 KB WebP.
    //
    // Presentation only. mediaUrl still returns the original, so the artwork
    // page and fullscreen keep full quality and nothing projected changes.
    // The responsive card media box crops with
    // object-fit: cover, so one number is asked for and the same crop is
    // simply made before the bytes are sent rather than after.
    const CARD_THUMBNAIL_SIZE = 600;

    // Display-only identity. Never infer the artwork chain from the connected wallet
    // or use this badge to authorize a transaction.
    const CARD_NETWORKS = Object.freeze({
        'base-sepolia': { name: 'Base Sepolia', icon: '/brand/base.svg' },
        'eth-sepolia': { name: 'Ethereum Sepolia', icon: '/brand/eth.png' },
        'base-mainnet': { name: 'Base', icon: '/brand/base.svg' },
        'eth-mainnet': { name: 'Ethereum', icon: '/brand/eth.png' },
        'arb-mainnet': { name: 'Arbitrum', icon: '/brand/wallet-networks/arbitrum-one.svg' },
        'opt-mainnet': { name: 'Optimism', icon: '/brand/wallet-networks/optimism.svg' },
        'matic-mainnet': { name: 'Polygon', icon: '/brand/wallet-networks/polygon.svg' },
        'linea-mainnet': { name: 'Linea', icon: '/brand/wallet-networks/linea.svg' },
        'bnb-mainnet': { name: 'BNB Chain', icon: '/brand/wallet-networks/binance-smart-chain.svg' },
        'avax-mainnet': { name: 'Avalanche', icon: '/brand/wallet-networks/avalanche.svg' },
        'robinhood-mainnet': { name: 'Robinhood Chain', icon: '/brand/wallet-networks/robinhood.svg' },
        'soneium-mainnet': { name: 'Soneium', icon: '/brand/wallet-networks/soneium.svg' },
        'unichain-mainnet': { name: 'Unichain', icon: '/brand/wallet-networks/unichain.svg' },
        'worldchain-mainnet': { name: 'World Chain', icon: '/brand/wallet-networks/world.svg' },
        'zora-mainnet': { name: 'Zora', icon: '/brand/wallet-networks/zora.svg' }
    });
    const CARD_CHAIN_SLUGS = Object.freeze({
        1: 'eth-mainnet', 10: 'opt-mainnet', 56: 'bnb-mainnet',
        137: 'matic-mainnet', 130: 'unichain-mainnet', 480: 'worldchain-mainnet',
        8453: 'base-mainnet', 84532: 'base-sepolia', 11155111: 'eth-sepolia',
        42161: 'arb-mainnet', 43114: 'avax-mainnet', 59144: 'linea-mainnet',
        1868: 'soneium-mainnet', 7777777: 'zora-mainnet'
    });

    function networkInfo(artwork = {}) {
        const explicit = artwork.chain_id ?? artwork.chainId ?? artwork.network_chain_id;
        const canonical = String(artwork.canonical_v41_id || artwork.id || '').match(/^v41:(\d+):/i)?.[1];
        // A supplied numeric chain overrides even a conflicting network name.
        const hasChain = explicit !== null && explicit !== undefined && String(explicit).trim() !== '';
        const chain = hasChain ? Number(explicit) : canonical ? Number(canonical) : null;
        const aliases = { basesepolia: 'base-sepolia', sepolia: 'eth-sepolia', base: 'base-mainnet', ethereum: 'eth-mainnet' };
        const raw = String(artwork.network || artwork.chain || artwork.chain_name || '').trim().toLowerCase();
        const slug = chain !== null ? CARD_CHAIN_SLUGS[chain] : (aliases[raw] || raw);
        const info = CARD_NETWORKS[slug];
        return info ? { slug, ...info } : null;
    }

    function createNetworkMarker(artwork = {}) {
        const info = networkInfo(artwork);
        if (!info) return null;
        const marker = document.createElement('span');
        marker.className = 'artsoul-chain-marker';
        marker.setAttribute('role', 'img');
        marker.setAttribute('aria-label', 'Network: ' + info.name);
        marker.title = info.name;
        const icon = document.createElement('img');
        icon.src = info.icon;
        icon.alt = '';
        icon.loading = 'lazy';
        icon.decoding = 'async';
        const label = document.createElement('span');
        label.textContent = info.name;
        marker.append(icon, label);
        return marker;
    }

    function reactNetworkMarker(h, artwork = {}) {
        const info = networkInfo(artwork);
        return info ? h('span', { className: 'artsoul-chain-marker', role: 'img', 'aria-label': 'Network: ' + info.name, title: info.name },
            h('img', { src: info.icon, alt: '', loading: 'lazy', decoding: 'async' }), h('span', null, info.name)) : null;
    }


    function cardThumbnailUrl(url, type) {
        // Still images only. A GIF put through a still transform loses its
        // animation, and video and audio are not images at all. The shared
        // helper re-checks the extension, so an animated file mislabelled as an
        // image is refused there too.
        if (type !== 'image') return url;
        const resize = window.ArtSoulStorageImage?.sized;
        return typeof resize === 'function' ? resize(url, CARD_THUMBNAIL_SIZE) : url;
    }

    function mediaDescriptor(artwork = {}) {
        const type = mediaType(artwork);
        const url = mediaUrl(artwork);
        return Object.freeze({
            type,
            url,
            // Card surfaces paint this; url stays the original for detail views.
            thumbnailUrl: cardThumbnailUrl(url, type),
            poster: type === 'video' ? posterUrl(artwork) : '',
            known: type !== 'unknown'
        });
    }

    function hasSafeMedia(artwork = {}) {
        const url = mediaDescriptor(artwork).url;
        if (!url) return false;
        return typeof window.ArtSoulSecurity?.isValidStorageUrl !== 'function' ||
            window.ArtSoulSecurity.isValidStorageUrl(url);
    }

    function stopCardActivation(event) {
        event.preventDefault();
        event.stopPropagation();
    }

    function stopCardPropagation(event) {
        event.stopPropagation();
    }

    function pauseOtherMedia(currentMedia) {
        if (currentMedia.paused || currentMedia.ended) return;
        document.querySelectorAll('audio, video').forEach(media => {
            if (media !== currentMedia && !media.paused) media.pause();
        });
    }

    function isolateMediaControl(element) {
        element.addEventListener('click', stopCardActivation);
        element.addEventListener('pointerdown', stopCardPropagation);
        element.addEventListener('mousedown', stopCardPropagation);
        element.addEventListener('touchstart', stopCardPropagation, { passive: true });
        element.addEventListener('dragstart', stopCardActivation);
        element.draggable = false;
    }

    function syncPlaybackButton(button, media, label) {
        const playing = !media.paused && !media.ended;
        button.dataset.state = playing ? 'playing' : 'paused';
        button.setAttribute('aria-label', `${playing ? 'Pause' : 'Play'} ${label}`);
    }

    function playPreview(media) {
        if (media.tagName === 'AUDIO' && window.ArtSoulArtworkAudio) return window.ArtSoulArtworkAudio.play(media);
        return media.play();
    }

    function previewMuted(media) {
        return media.tagName === 'AUDIO' && window.ArtSoulArtworkAudio ? window.ArtSoulArtworkAudio.isMuted(media) : media.muted;
    }

    function createPlaybackButton(media, label, onPlayError) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'artsoul-media-toggle';
        button.dataset.allowRapid = 'true';
        button.dataset.state = 'paused';
        button.setAttribute('aria-label', `Play ${label}`);
        isolateMediaControl(button);
        button.addEventListener('click', () => {
            if (media.paused || media.ended) playPreview(media).catch(error => {
                syncPlaybackButton(button, media, label);
                if (media.paused) onPlayError?.(error);
            });
            else media.pause();
        });
        return button;
    }

    function syncMuteButton(button, media, label) {
        const muted = previewMuted(media);
        button.dataset.muted = String(muted);
        button.setAttribute('aria-label', `${muted ? 'Unmute' : 'Mute'} ${label}`);
    }

    function bindPreviewStatus(media, show) {
        let unsubscribe;
        let waitingAt = null;
        let started = false;
        const events = ['play', 'playing', 'waiting', 'timeupdate', 'volumechange', 'seeked', 'pause', 'ended', 'emptied', 'loadedmetadata', 'durationchange'];
        function display(type) {
            const position = media.tagName === 'AUDIO' && window.ArtSoulArtworkAudio
                ? window.ArtSoulArtworkAudio.elapsed(media) : media.currentTime || 0;
            if (type === 'play' || type === 'playing') started = true;
            if (type === 'emptied') started = false;
            if (type === 'playing' || media.paused || position !== waitingAt) waitingAt = null;
            if (type === 'waiting' && media.readyState < 3) waitingAt = position;
            if (!started) show(media.tagName);
            else if (!media.paused && !position && (waitingAt !== null || media.readyState < 3)) show('Wait');
            else {
                const seconds = Math.floor(position);
                show(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
            }
        }
        function sample() {
            if (!media.isConnected || media.ownerDocument.hidden || media.paused || media.ended) {
                unsubscribe = null;
                return false;
            }
            display('sample');
        }
        function update({ type }) {
            if (media.tagName === 'AUDIO' && (type === 'loadedmetadata' || type === 'durationchange')) window.ArtSoulArtworkAudio?.knownDuration(media);
            if (media.paused || media.ended || type === 'emptied') {
                unsubscribe?.();
                unsubscribe = null;
            } else if (!unsubscribe && (type === 'play' || type === 'playing')) {
                // Some mobile engines deliver timeupdate sparsely after a mute change.
                // Sample the real playhead on the existing shared ticker until playback stops.
                unsubscribe = subscribeSecond(sample);
            }
            display(type);
        }
        for (const type of events) media.addEventListener(type, update);
        if (!media.paused && !media.ended) update({ type: 'play' });
        else display('bind');
        return () => {
            unsubscribe?.();
            for (const type of events) media.removeEventListener(type, update);
        };
    }

    function togglePreviewMute(media, onPlayError) {
        const wasPlaying = !media.paused && !media.ended;
        const muted = !previewMuted(media);
        if (media.tagName === 'AUDIO' && window.ArtSoulArtworkAudio) window.ArtSoulArtworkAudio.setMuted(media, muted);
        else media.muted = muted;
        // Reaffirm active playback within the Unmute gesture. WebKit can queue the
        // sound-policy change before reflecting it in paused or the volumechange event.
        if (wasPlaying && (!muted || media.paused) && !media.ended && media.isConnected && !media.ownerDocument.hidden) {
            playPreview(media).catch(error => { if (media.paused) onPlayError?.(error); });
        }
    }

    function createMuteButton(media, label, onPlayError) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'artsoul-media-mute';
        button.dataset.allowRapid = 'true';
        isolateMediaControl(button);
        button.addEventListener('click', () => {
            togglePreviewMute(media, onPlayError);
            syncMuteButton(button, media, label);
        });
        syncMuteButton(button, media, label);
        return button;
    }

    function hasWinnerOrBid(artwork = {}) {
        return [artwork.winner, artwork.auction_winner_address, artwork.current_bidder, artwork.highest_bidder]
            .some(value => /^0x[0-9a-f]{40}$/.test(normalize(value)) && normalize(value) !== ZERO_ADDRESS) ||
            [artwork.current_bid, artwork.highest_bid, artwork.winning_bid, artwork.final_price,
                artwork.bid_count, artwork.bids_count, artwork.auction_bid_count].some(value => toNumber(value) > 0);
    }

    function activeAuctionId(artwork = {}) {
        const value = artwork.active_auction_id || artwork.activeAuctionId || artwork.auction_id;
        if (value === undefined || value === null || value === '' || value === '0' || value === 0) return '';
        return String(value);
    }

    function isMinted(artwork = {}) {
        const tokenId = normalize(artwork.token_id || artwork.tokenId);
        return Boolean(artwork.minted) || Boolean(tokenId && tokenId !== '0' && tokenId !== 'none');
    }

    // Presentation only; on-chain state stays in statusInfo, used for actions.
    function cardPreviewInfo(artwork = {}, now = Date.now()) {
        const state = statusInfo(artwork, now);
        if (state.key === 'live') return { key: 'live', label: 'Auction open' };
        if (state.key === 'listed') return { key: 'listed', label: 'For sale' };
        if (state.key === 'sold' && isMinted(artwork)) return { key: 'sold', label: 'NFT' };
        if (state.key === 'not_minted' || state.key === 'ended_no_bids') return { key: 'not_minted', label: 'Discover' };
        return state;
    }

    function cardPriceMark(price) {
        return /\bETH$/.test(String(price || '')) ? '/brand/eth.png' : '';
    }

    // A single contextual row, rather than repeated mint/network/status chips.
    // A retained listing price is not an offer once the NFT is unlisted.
    function cardSummary(artwork = {}, now = Date.now()) {
        if (artwork.source === 'ordinary_artwork_receipts') {
            return artwork.primary_sale_eth ? { label: 'Primary sale', value: artwork.primary_sale_eth + ' test ETH' }
                : { label: 'Status', value: 'Registration recorded' };
        }
        const state = statusInfo(artwork, now);
        if (state.key === 'finalizing') return { label: 'Status', value: 'Updating' };
        if (state.key === 'ended_no_bids') return { label: 'Auction', value: 'Ended without bids' };
        if (isMinted(artwork) && !isListedForSale(artwork)) {
            return { label: 'Status', value: 'Not for sale' };
        }
        const hasBidPrice = [artwork.current_bid, artwork.highest_bid, artwork.winning_bid, artwork.final_price].some(value => toNumber(value) > 0);
        if (!hasBidPrice && (state.key === 'awaiting_close' || state.key === 'awaiting_settlement' || state.key === 'settlement_expired')) {
            return { label: 'Bid', value: 'Recorded' };
        }
        let price = formatPrice(artwork);
        if (!price) return { label: 'Price', value: 'Not set' };
        const chain = Number(artwork.chain_id || artwork.chainId ||
            String(artwork.canonical_v41_id || artwork.id || '').match(/^v41:(\d+):/i)?.[1]);
        if ([84532, 11155111].includes(chain)) price = price.replace(/ ETH$/, ' test ETH');
        const label = isListedForSale(artwork) ? 'Asking price' : hasBidPrice
            ? (state.key === 'live' ? 'Current bid' : 'Final bid') : 'Starting price';
        return { label, value: price };
    }

    function isListedForSale(artwork = {}) {
        const listingStatus = normalize(artwork.listing_status || artwork.resale_status || artwork.status);
        const listingPrice = toNumber(artwork.sale_price || artwork.resale_price || artwork.listing_price);
        const discoveryTab = window.ArtSoulDiscovery?.galleryTabForArtwork?.(artwork);
        return isMinted(artwork) && listingPrice > 0 && (
            discoveryTab === 'marketplace' ||
            ['for_sale', 'listed', 'resale_listed', 'active'].includes(listingStatus)
        );
    }

    function statusInfo(artwork = {}, now = Date.now()) {
        const status = normalize(artwork.status || artwork.auction_state || artwork.lifecycle_state || artwork.nft_status);
        const endTime = toTimestamp(artwork.auction_end_time || artwork.end_time || artwork.endTime);
        const expired = Boolean(endTime && endTime <= now);
        const hasBid = hasWinnerOrBid(artwork);
        const minted = isMinted(artwork);
        const noBids = status.includes('no_bid');
        const ended = status === 'awaiting_end' || status === 'auction_ended' || status === 'ended';
        const defaulted = status.includes('default') || status.includes('unsettled');
        const awaitingSettlement = status.includes('settlement_pending') || status === 'waiting_payment';
        // A deadline can arrive as unix seconds, as a numeric string, or as an ISO
        // date, depending on which projection built the card.
        const rawDeadline = artwork.settlement_deadline ?? artwork.settlementDeadline ?? artwork.winner_deadline;
        const settlementDeadline = toTimestamp(Number(rawDeadline) || rawDeadline);
        const settlementClosed = Boolean(settlementDeadline && now > settlementDeadline + SETTLEMENT_CLOCK_MARGIN_MS);
        const pendingCreated = toTimestamp(artwork.created_at || artwork.createdAt || artwork.saved_at || artwork.savedAt);
        const recentPending = artwork.source === 'pending_indexer' && (!pendingCreated || now - pendingCreated <= RECENT_PENDING_MS);

        if (recentPending) return { key: 'finalizing', label: 'Finalizing...' };
        if (isListedForSale(artwork)) return { key: 'listed', label: 'For sale' };
        if (minted || status === 'sold' || status === 'settled') return { key: 'sold', label: 'Sold' };
        if (awaitingSettlement) {
            // "Awaiting payment" nine days after the deadline tells a winner to pay
            // into a window the contract has already closed.
            return settlementClosed
                ? { key: 'settlement_expired', label: 'Payment window closed' }
                : { key: 'awaiting_settlement', label: 'Awaiting payment' };
        }
        if (!hasBid && (noBids || expired || ended || defaulted)) {
            return { key: 'ended_no_bids', label: 'No bids' };
        }
        if (defaulted) return { key: 'unsettled', label: 'Unsettled' };
        if ((expired || ended) && hasBid) {
            return { key: 'awaiting_close', label: 'Bidding ended' };
        }
        if (activeAuctionId(artwork) && !expired && !minted) return { key: 'live', label: 'Live' };
        return { key: 'not_minted', label: 'Not yet minted' };
    }

    function auctionEndTimestamp(artwork = {}) {
        return toTimestamp(artwork.auction_end_time || artwork.end_time || artwork.endTime);
    }

    function auctionWasExtended(auction = {}) {
        const original = toTimestamp(auction.auction_original_end_time || auction.originalEndTime);
        return original > 0 && auctionEndTimestamp(auction) > original;
    }

    function formatAuctionCountdown(endTime, now = Date.now()) {
        const remainingMs = Math.max(0, toTimestamp(endTime) - now);
        if (remainingMs <= 0) return 'Ended';

        const totalSeconds = Math.ceil(remainingMs / 1000);
        const days = Math.floor(totalSeconds / 86400);
        const hours = Math.floor((totalSeconds % 86400) / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;

        if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}h`;
        if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
        return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
    }

    function countdownInfo(artwork = {}, now = Date.now()) {
        const endTime = auctionEndTimestamp(artwork);
        if (!endTime || statusInfo(artwork, now).key !== 'live') return null;
        return { endTime, label: formatAuctionCountdown(endTime, now) };
    }

    function stopCountdownTimerIfIdle() {
        if (countdownListeners.size || countdownTimerId === null) return;
        window.clearInterval?.(countdownTimerId);
        countdownTimerId = null;
    }

    function tickCountdowns(now = Date.now()) {
        countdownListeners.forEach(listener => {
            if (listener(now) === false) countdownListeners.delete(listener);
        });
        stopCountdownTimerIfIdle();
    }

    function subscribeSecond(listener) {
        countdownListeners.add(listener);
        if (countdownTimerId === null && typeof window.setInterval === 'function') {
            countdownTimerId = window.setInterval(() => tickCountdowns(), 1000);
        }
        return () => {
            countdownListeners.delete(listener);
            stopCountdownTimerIfIdle();
        };
    }

    function countdownAriaLabel(label, extended) {
        return extended ? `Bidding extended. Auction ends in ${label}` : `Auction ends in ${label}`;
    }

    function createCountdownElement(artwork = {}, onEnd = null) {
        const info = countdownInfo(artwork);
        if (!info) return null;

        const pill = document.createElement('span');
        pill.className = 'artsoul-card-countdown';
        pill.dataset.auctionEnd = String(info.endTime);
        pill.setAttribute('role', 'timer');
        pill.setAttribute('aria-live', 'off');
        // Cards are built off-DOM. Paint the initial value before insertion;
        // only later ticks should stop when the card is disconnected.
        const extended = auctionWasExtended(artwork);
        pill.textContent = extended ? 'Extended / ' + info.label : info.label;
        pill.setAttribute('aria-label', countdownAriaLabel(info.label, extended));

        const update = (now = Date.now()) => {
            if ('isConnected' in pill && !pill.isConnected) return false;
            const label = formatAuctionCountdown(info.endTime, now);
            if (label === 'Ended') {
                pill.remove();
                onEnd?.(now);
                return false;
            }
            pill.textContent = extended ? 'Extended / ' + label : label;
            pill.setAttribute('aria-label', countdownAriaLabel(label, extended));
            return true;
        };

        subscribeSecond(update);
        return pill;
    }

    function discoveryStatusInfo(artwork = {}) {
        return statusInfo(artwork);
    }

    function formatPrice(artwork = {}) {
        const candidates = isMinted(artwork)
            ? [artwork.sale_price, artwork.resale_price, artwork.listing_price, artwork.floor_price, artwork.canonical_floor, artwork.price]
            : [artwork.current_bid, artwork.highest_bid, artwork.winning_bid, artwork.final_price, artwork.start_price, artwork.creator_value, artwork.price];

        for (const value of candidates) {
            const numeric = Number(value);
            if (Number.isFinite(numeric) && numeric > 0) return `${value} ETH`;
        }
        return '';
    }

    function signalsText(artwork = {}, includeZero = false) {
        const signals = window.ArtSoulDiscovery?.getSocialSignals?.(artwork) || {};
        const likes = toNumber(signals.likes ?? artwork.like_count ?? artwork.vote_count);
        const wouldBuy = toNumber(signals.wouldBuy ?? artwork.would_buy_count);
        const watching = toNumber(signals.watching ?? artwork.watching_count);
        if (includeZero) {
            return `${likes} likes / ${wouldBuy} would buy / ${watching} watching`;
        }
        const parts = [];
        if (likes) parts.push(`${likes} likes`);
        if (wouldBuy) parts.push(`${wouldBuy} would buy`);
        if (watching) parts.push(`${watching} watching`);
        return parts.join(' / ');
    }

    function detailHref(artwork = {}) {
        const canonical = artwork.canonical_v41_id ||
            ((artwork.chain_id || artwork.chainId) && (artwork.artwork_id || artwork.artworkId || artwork.blockchain_id)
                ? `v41:${artwork.chain_id || artwork.chainId}:${artwork.artwork_id || artwork.artworkId || artwork.blockchain_id}`
                : '');
        const id = canonical || artwork.id || '';
        if (!id) return '';
        return window.ArtSoulArtworkUrl.artworkPath(id, artwork);
    }

    function isRegistration(artwork) {
        return artwork?.source === 'ordinary_artwork_receipts' && artwork.chain_id === 84532 &&
            !isHidden(artwork) && /^0x[0-9a-f]{64}$/i.test(artwork.transaction_hash) &&
            !!artwork.core_address && !!artwork.nft_address && Boolean(detailHref(artwork));
    }

    function registrationCard(h, artwork) {
        return h('a', { className: 'artsoul-artwork-card artsoul-card-body', href: detailHref(artwork) },
            h('strong', { className: 'artsoul-card-title' }, artwork.title || `Artwork #${artwork.artwork_id}`),
            h('span', { className: 'artsoul-card-creator' }, 'Creator: ' + creatorLabel(artwork)),
            h('span', { className: 'artsoul-card-status' }, artwork.token_id ? `Minted NFT #${artwork.token_id}` : 'Registration recorded'),
            artwork.auction_winner_address && h('span', { className: 'artsoul-card-creator' },
                'First Collector: ' + shortId(artwork.auction_winner_address)),
            artwork.token_id && h('span', { className: 'artsoul-card-creator' },
                'Owner: ' + (shortId(artwork.current_owner_address) || 'Awaiting verification')),
            artwork.primary_sale_eth && h('span', { className: 'artsoul-card-status' },
                'Primary sale: ' + artwork.primary_sale_eth + ' test ETH'));
    }

    function cardActionItems(artwork = {}, config = {}) {
        const href = detailHref(artwork);
        if (!href || href.includes('id=pending%3A')) return [];
        const items = [];
        const actionHref = action => `${href}${href.includes('?') ? '&' : '?'}action=${action}`;
        const id = String(artwork.canonical_v41_id || artwork.id || '').match(/^v41:(\d+):(\d{1,78})$/);
        const chain = Number(artwork.chain_id ?? artwork.chainId ?? id?.[1]);
        const registeredId = String(artwork.blockchain_id ?? artwork.artwork_id ?? id?.[2] ?? '');
        const registered = /^\d{1,78}$/.test(registeredId);
        const creator = normalize(artwork.creator_id || artwork.creator);
        const qualified = Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address');
        if (!qualified && registered && chain === 84532 && /^0x[0-9a-f]{40}$/.test(creator) && creator !== ZERO_ADDRESS &&
            config.donations?.enabled === true && config.donations.chainId === 84532) {
            items.push({ label: 'Donate', href: actionHref('donate') });
        }
        if (!qualified && registered && [84532, 11155111].includes(chain) && config.reportingEnabled === true) {
            items.push({ label: 'Report', href: actionHref('report') });
        }
        // v41_artworks retains the ArtworkRegistered transaction, including
        // after re-auction and mint. Never substitute an auction/pending hash.
        const tx = String(artwork.transaction_hash || '');
        const explorer = { 84532: 'https://sepolia.basescan.org', 11155111: 'https://sepolia.etherscan.io' }[chain];
        if (registered && artwork.source === 'v41_projection' && explorer && /^0x[0-9a-fA-F]{64}$/.test(tx)) {
            items.push({ label: 'Creation transaction', href: `${explorer}/tx/${tx}`, external: true });
        }
        return items;
    }

    function cardDetailsText(artwork, now = Date.now()) {
        const summary = cardSummary(artwork, now);
        return [artwork.title || 'Untitled Artwork', `Creator: ${creatorLabel(artwork)}`,
            window.ArtSoulArtworkAura?.(artwork)?.label,
            `Status: ${cardPreviewInfo(artwork, now).label}`, `${summary.label}: ${summary.value}`].filter(Boolean).join('\n');
    }

    // Both renderers use this disclosure; opening it only reads cached public
    // configuration. Actual writes remain in the artwork page's checked forms.
    function createActionMenu(artwork) {
        const href = detailHref(artwork);
        if (!href || href.includes('id=pending%3A')) return null;
        const menu = document.createElement('details');
        menu.className = 'artsoul-card-menu';
        const toggle = document.createElement('summary');
        toggle.className = 'artsoul-card-menu-toggle';
        toggle.textContent = '⋯';
        toggle.setAttribute('aria-label', `Actions for ${artwork.title || 'artwork'}`);
        toggle.dataset.allowRapid = 'true';
        const list = document.createElement('div');
        list.className = 'artsoul-card-menu-list';
        const actionList = document.createElement('div');
        const feedback = document.createElement('p');
        feedback.className = 'artsoul-card-menu-status';
        feedback.setAttribute('role', 'status');
        feedback.hidden = true;
        list.append(actionList, feedback);
        menu.append(toggle, list);
        ['click', 'pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(type =>
            menu.addEventListener(type, stopCardPropagation));
        menu.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); menu.open = false; toggle.focus(); }
        });
        let request = 0;
        let renderedItems = '';
        const positionList = () => {
            menu.dataset.placement = '';
            if (!list.getBoundingClientRect || !toggle.getBoundingClientRect) return;
            const viewport = window.visualViewport;
            const top = viewport?.offsetTop || 0;
            const bottom = top + (viewport?.height || window.innerHeight);
            const trigger = toggle.getBoundingClientRect();
            const panel = list.getBoundingClientRect();
            if (panel.bottom > bottom - 8 && trigger.top - panel.height - 6 >= top + 8) {
                menu.dataset.placement = 'above';
            }
        };
        const render = config => {
            const items = cardActionItems(artwork, config);
            const signature = JSON.stringify(items);
            if (signature === renderedItems) return;
            renderedItems = signature;
            const focusedHref = actionList.contains(document.activeElement) ? document.activeElement.href : '';
            actionList.replaceChildren();
            items.forEach(item => {
                const link = document.createElement('a');
                link.href = item.href;
                link.textContent = item.label;
                if (item.external) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
                link.dataset.allowRapid = 'true';
                link.addEventListener('click', event => {
                    event.stopPropagation();
                    menu.open = false;
                });
                actionList.appendChild(link);
                if (focusedHref && link.href === focusedHref) link.focus();
            });
            if (focusedHref && !actionList.contains(document.activeElement)) toggle.focus();
        };
        menu.addEventListener('toggle', async () => {
            const current = ++request;
            if (!menu.open) return;
            document.querySelectorAll('.artsoul-card-menu[open]').forEach(other => { if (other !== menu) other.open = false; });
            render(window.ArtSoulPublicConfigData || {});
            feedback.textContent = 'Loading actions…';
            feedback.hidden = Boolean(window.ArtSoulPublicConfigData);
            positionList();
            try {
                const config = await window.ArtSoulPublicConfig?.load?.();
                if (!menu.isConnected || !menu.open || current !== request) return;
                if (!config) throw new Error('Action configuration unavailable');
                render(config);
                feedback.hidden = true;
                feedback.textContent = '';
                positionList();
            } catch {
                if (!menu.isConnected || !menu.open || current !== request) return;
                // Keep existing links; a failed read never enables additional actions.
                feedback.textContent = 'Actions could not load. Close and reopen to retry.';
                feedback.hidden = false;
                positionList();
            }
        });
        return menu;
    }

    function createSavedControl(artwork = {}, { detail = false } = {}) {
        if (Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address')) return null;
        const id = String(artwork.artwork_id || artwork.artworkId || artwork.blockchain_id || '');
        const chain = Number(artwork.chain_id || artwork.chainId);
        if (!/^[1-9][0-9]{0,77}$/.test(id) || !Number.isSafeInteger(chain)) return null;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = detail ? 'saved-button saved-button-detail' : 'saved-button saved-button-overlay';
        button.hidden = true;
        // Saved serializes its own requests; the generic capture guard would
        // disable this button before its handler gets to inspect the click.
        button.dataset.allowRapid = 'true';
        button.dataset.savedArtwork = id;
        button.dataset.savedChain = String(chain);
        button.setAttribute('aria-label', 'Add to Favorites');
        button.setAttribute('aria-pressed', 'false');
        button.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="saved-icon-shape" d="M7 3.5h10a2 2 0 0 1 2 2v15l-7-4-7 4v-15a2 2 0 0 1 2-2Z"/><path class="saved-icon-check" d="m8.5 9 2.3 2.3 4.7-4.6"/></svg>';
        button.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            void window.ArtSoulSaved?.toggle(button);
        });
        return button;
    }

    function ReactSavedControl({ artwork, detail = false }) {
        const ref = window.React.useRef(null);
        window.React.useEffect(() => {
            const button = createSavedControl(artwork, { detail });
            if (button) ref.current?.appendChild(button);
            return () => button?.remove();
        }, [artwork, detail]);
        return window.React.createElement('span', { ref, className: 'artsoul-card-menu-host' });
    }

    function ReactActionMenu({ artwork }) {
        const React = window.React;
        const ref = React.useRef(null);
        React.useEffect(() => {
            const menu = createActionMenu(artwork);
            if (menu) ref.current?.appendChild(menu);
            return () => menu?.remove();
        }, [artwork]);
        return React.createElement('span', { ref, className: 'artsoul-card-menu-host' });
    }

    function videoPreviewSource(url, poster) {
        // Request the preview frame as part of the initial load. Seeking after
        // metadata made the browser paint a black frame and a second spinner.
        return url && !poster && !url.includes('#') ? url + '#t=0.1' : url;
    }

    function retryVideoPreview(video, url, poster) {
        const preview = videoPreviewSource(url, poster);
        if (preview === url || video.getAttribute('src') !== preview) return false;
        // Some WebKit builds can decode the original but reject the generated time fragment.
        const resume = video.isConnected && !video.ownerDocument.hidden && !video.paused && !video.ended;
        video.src = url;
        if (resume) {
            // Clear the failed resource before carrying this Play request to the original.
            video.load();
            video.play().catch(() => {});
        }
        return true;
    }

    function startVideoFromPreview(video, url, poster) {
        if (video.dataset.artsoulPlayedSource === url || videoPreviewSource(url, poster) === url ||
            video.getAttribute?.('src') === url) return;
        video.dataset.artsoulPlayedSource = url;
        // Preserve the very start of the soundtrack. An explicit scrub to a
        // different time before the first Play takes precedence.
        if (Math.abs(video.currentTime - Math.min(0.1, video.duration || 0.1)) <= 0.02) video.currentTime = 0;
    }

    function restoreVideoPreview(video) {
        if (!video.readyState) return;
        const generatedPreview = Boolean(video.dataset.artsoulPlayedSource);
        delete video.dataset.artsoulPlayedSource;
        if (!generatedPreview && video.src?.includes('#')) return;
        const previewTime = generatedPreview ? Math.min(0.1, video.duration || 0.1) : 0;
        if (video.currentTime > previewTime + 0.02) video.currentTime = previewTime;
    }

    function createMediaLoadingElement() {
        const loading = document.createElement('div');
        loading.className = 'artsoul-media-loading';
        loading.setAttribute('role', 'status');
        loading.setAttribute('aria-label', 'Loading media');
        return loading;
    }

    function createVideoFirstPaintGuard(video, descriptor) {
        const loadingFrame = () => {
            const loading = createMediaLoadingElement();
            // WebKit can defer loadeddata until playback even after metadata arrives.
            for (const event of ['loadedmetadata', 'loadeddata', 'seeked', 'play']) {
                video.addEventListener(event, () => loading.remove(), { once: true });
            }
            return loading;
        };
        if (!descriptor.poster) return loadingFrame();

        const guard = document.createElement('img');
        guard.className = 'artsoul-video-poster';
        guard.src = descriptor.poster;
        guard.alt = '';
        guard.loading = 'lazy';
        guard.decoding = 'async';
        video.addEventListener('play', () => guard.remove(), { once: true });
        guard.onerror = () => {
            video.poster = '';
            if (video.readyState >= 1) guard.remove();
            else guard.replaceWith(loadingFrame());
        };
        return guard;
    }

    function reviveMediaPreviews(root = document) {
        root.querySelectorAll('.artsoul-card-media video').forEach((video) => {
            video.pause();
            const container = video.closest('.artsoul-card-media-video');
            if (container) container.dataset.playing = 'false';
            const toggle = container?.querySelector('.artsoul-media-toggle');
            if (toggle) syncPlaybackButton(toggle, video, 'video preview');
            restoreVideoPreview(video);
        });

        root.querySelectorAll('.artsoul-card-audio-element').forEach((audio) => {
            audio.pause();
            const wrap = audio.closest('.artsoul-card-audio');
            const avatar = wrap?.querySelector('.artsoul-card-audio-avatar');
            const toggle = wrap?.querySelector('.artsoul-media-toggle');
            if (avatar) avatar.dataset.playing = 'false';
            if (toggle) syncPlaybackButton(toggle, audio, 'audio preview');
        });

        if (window.matchMedia('(min-width: 769px) and (prefers-reduced-motion: no-preference)').matches) {
            root.querySelectorAll('.artsoul-card-audio-avatar').forEach((avatar) => {
                avatar.getAnimations?.().forEach((animation) => animation.play());
            });
        }

        window.dispatchEvent(new CustomEvent('artsoul:media-previews-restored'));
    }

    function createMediaElement(artwork = {}, onUnavailable = null) {
        const descriptor = mediaDescriptor(artwork);
        const { type, url } = descriptor;
        const container = document.createElement('div');
        container.className = 'artsoul-card-media';

        if (!descriptor.known) {
            container.appendChild(createMediaLoadingElement());
            return container;
        }

        if (type === 'video') {
            container.classList.add('artsoul-card-media-video');
            container.dataset.playing = 'false';
            const video = document.createElement('video');
            video.src = videoPreviewSource(url, descriptor.poster);
            video.className = 'artsoul-card-media-object';
            video.preload = 'metadata';
            video.poster = descriptor.poster;
            video.playsInline = true;
            video.muted = true;
            video.style.pointerEvents = 'none';
            const badge = document.createElement('span');
            badge.className = 'artsoul-card-media-badge';
            badge.textContent = 'VIDEO';
            bindPreviewStatus(video, status => {
                if (badge.textContent !== status) badge.textContent = status;
            });
            const controls = document.createElement('div');
            controls.className = 'artsoul-card-media-controls';
            isolateMediaControl(controls);
            const toggle = createPlaybackButton(video, 'video preview');
            const mute = createMuteButton(video, 'video preview');
            const sync = () => {
                container.dataset.playing = String(!video.paused && !video.ended);
                syncPlaybackButton(toggle, video, 'video preview');
            };
            video.addEventListener('play', () => {
                startVideoFromPreview(video, url, descriptor.poster);
                pauseOtherMedia(video);
                sync();
            });
            video.addEventListener('pause', sync);
            video.addEventListener('ended', sync);
            video.addEventListener('error', () => {
                if (!retryVideoPreview(video, url, descriptor.poster)) onUnavailable?.();
            });
            video.addEventListener('volumechange', () => syncMuteButton(mute, video, 'video preview'));
            controls.append(toggle, mute);
            container.append(video, badge, controls, createVideoFirstPaintGuard(video, descriptor));
            return container;
        }

        if (type === 'audio') {
            const audioWrap = document.createElement('div');
            audioWrap.className = 'artsoul-card-audio';
            const label = document.createElement('div');
            label.className = 'artsoul-card-audio-label';
            label.textContent = 'AUDIO';
            const avatar = document.createElement('img');
            avatar.className = 'artsoul-card-audio-avatar';
            avatar.src = '/brand/artsoul-audio-cover-384.webp';
            avatar.alt = '';
            avatar.loading = 'lazy';
            avatar.decoding = 'async';
            avatar.dataset.playing = 'false';
            const audio = document.createElement('audio');
            if (window.ArtSoulStorageImage?.isValidStorageUrl(url)) audio.crossOrigin = 'anonymous';
            audio.src = url;
            audio.preload = 'none';
            audio.className = 'artsoul-card-audio-element';
            const controls = document.createElement('div');
            controls.className = 'artsoul-card-media-controls';
            isolateMediaControl(controls);
            const reportPlayError = error => {
                if (error.name === 'AbortError') return;
                label.textContent = 'Retry';
                toggle.setAttribute('aria-label', 'Retry audio preview');
            };
            const toggle = createPlaybackButton(audio, 'audio preview', reportPlayError);
            const mute = createMuteButton(audio, 'audio preview', reportPlayError);
            const sync = () => {
                const playing = !audio.paused && !audio.ended;
                avatar.dataset.playing = String(playing);
                syncPlaybackButton(toggle, audio, 'audio preview');
            };
            audio.addEventListener('play', () => { pauseOtherMedia(audio); sync(); });
            audio.addEventListener('pause', sync);
            audio.addEventListener('ended', sync);
            audio.addEventListener('error', () => onUnavailable?.());
            bindPreviewStatus(audio, status => {
                if (label.textContent !== status) label.textContent = status;
            });
            audio.addEventListener('volumechange', () => syncMuteButton(mute, audio, 'audio preview'));
            controls.append(toggle, mute);
            audioWrap.appendChild(label);
            audioWrap.appendChild(avatar);
            audioWrap.appendChild(controls);
            audioWrap.appendChild(audio);
            container.appendChild(audioWrap);
            return container;
        }

        const img = document.createElement('img');
        // Card surfaces paint the transformed copy; url stays the original.
        img.src = descriptor.thumbnailUrl || url;
        img.alt = artwork.title || 'Artwork';
        img.className = 'artsoul-card-media-object';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.onerror = () => onUnavailable?.();
        container.appendChild(img);
        const typeBadge = document.createElement('span');
        typeBadge.className = 'artsoul-card-media-badge artsoul-card-media-badge-image';
        typeBadge.textContent = 'IMAGE';
        container.appendChild(typeBadge);
        return container;
    }

    function createCardElement(artwork = {}, options = {}) {
        if (options.respectHidden !== false && isHidden(artwork)) return null;
        if (!hasSafeMedia(artwork)) return isRegistration(artwork) ? registrationCard(cardElement, artwork) : null;

        const href = options.href === false ? '' : (options.href || detailHref(artwork));
        const card = document.createElement('div');
        const minimal = options.minimal === true;
        const surfaceClass = options.surface ? ` artsoul-artwork-card-${options.surface}` : '';
        card.className = `artsoul-artwork-card${minimal ? ' artsoul-artwork-card-minimal' : ''}${surfaceClass}`;
        const aura = window.ArtSoulArtworkAura?.(artwork);
        if (aura) card.className += ' ' + aura.className;
        if (options.onClick) card.addEventListener('click', options.onClick);

        const status = cardPreviewInfo(artwork);
        const body = document.createElement('div');
        body.className = 'artsoul-card-body';

        const title = document.createElement('h3');
        title.className = 'artsoul-card-title';
        title.textContent = artwork.title || 'Untitled Artwork';
        const titleRow = document.createElement('div');
        titleRow.className = 'artsoul-card-title-row';
        titleRow.appendChild(title);
        const chainMarker = createNetworkMarker(artwork);
        if (chainMarker) titleRow.appendChild(chainMarker);

        const creator = document.createElement('p');
        creator.className = 'artsoul-card-creator';
        creator.textContent = `Creator: ${creatorLabel(artwork)}`;
        decorateIdentity(title, creator, artwork, aura);

        const meta = document.createElement('div');
        meta.className = 'artsoul-card-meta';
        const badge = document.createElement('span');
        badge.className = `artsoul-card-status artsoul-card-status-${status.key}`;
        badge.textContent = status.label;
        meta.appendChild(badge);

        const summary = cardSummary(artwork);
        const priceLabel = document.createElement('span');
        priceLabel.className = 'artsoul-card-price-label';
        priceLabel.textContent = summary.label;
        const priceEl = document.createElement('span');
        priceEl.className = 'artsoul-card-price';
        const mark = cardPriceMark(summary.value) ? document.createElement('img') : null;
        if (mark) {
            mark.className = 'artsoul-card-price-mark';
            mark.src = cardPriceMark(summary.value);
            mark.alt = '';
            mark.setAttribute('aria-hidden', 'true');
            priceEl.appendChild(mark);
        }
        const value = document.createElement('span');
        value.textContent = summary.value;
        priceEl.appendChild(value);
        meta.append(priceLabel, priceEl);
        body.appendChild(titleRow);
        body.appendChild(creator);
        body.appendChild(meta);
        const menu = href ? createActionMenu(artwork) : null;
        if (artwork.pending_auction_sync) {
            const sync = document.createElement('p');
            sync.className = 'artsoul-card-creator';
            sync.setAttribute('role', 'status');
            sync.textContent = 'Transaction confirmed. Updating auction data.';
            body.appendChild(sync);
        }

        // Keep footer controls anchored to the media, not the variable-height card body.
        const preview = document.createElement('div');
        preview.className = 'artsoul-card-preview';
        preview.appendChild(createMediaElement(artwork, () => card.remove()));
        const saved = href ? createSavedControl(artwork) : null;
        if (saved) preview.appendChild(saved);
        card.appendChild(preview);
        card.appendChild(body);
        if (aura?.borderLabel) {
            const caption = window.ArtSoulAuraCaption?.(cardElement, aura.borderLabel);
            if (caption) card.appendChild(caption);
        }
        if (menu) card.appendChild(menu);
        let link = null;
        const countdown = createCountdownElement(artwork, now => {
            // The clock changes presentation even before an indexer response.
            // Keep the body and accessible label in step with the same timer.
            const next = cardPreviewInfo(artwork, now);
            badge.className = `artsoul-card-status artsoul-card-status-${next.key}`;
            badge.textContent = next.label;
            const summary = cardSummary(artwork, now);
            priceLabel.textContent = summary.label;
            value.textContent = summary.value;
            if (!cardPriceMark(summary.value)) mark?.remove();
            if (link) {
                link.title = cardDetailsText(artwork, now);
                link.setAttribute('aria-label', `Open ${link.title.replace(/\n/g, '. ')}`);
            }
        });
        if (countdown) card.appendChild(countdown);
        if (href) {
            link = document.createElement('a');
            link.className = 'artsoul-card-link';
            link.href = href;
            link.title = cardDetailsText(artwork);
            link.setAttribute('aria-label', `Open ${link.title.replace(/\n/g, '. ')}`);
            card.appendChild(link);
        }
        return card;
    }

    function reactMediaLoading(h) {
        return h('div', { className: 'artsoul-media-loading', role: 'status', 'aria-label': 'Loading media' });
    }

    function ReactMedia({ artwork, onUnavailable = null }) {
        const React = window.React;
        const h = React.createElement;
        const descriptor = mediaDescriptor(artwork);
        const { type, url } = descriptor;
        if (!url || !hasSafeMedia(artwork)) return null;
        if (!descriptor.known) {
            return h('div', { className: 'artsoul-card-media' }, reactMediaLoading(h));
        }
        if (type === 'video') return h(ReactVideoPreview, { artwork, descriptor, onUnavailable });
        if (type === 'audio') return h(ReactAudioPreview, { artwork, url, onUnavailable });
        return h('div', { className: 'artsoul-card-media' },
            h('img', {
                // Card surfaces paint the transformed copy; url stays the original.
                src: descriptor.thumbnailUrl || url,
                alt: artwork.title || 'Artwork',
                className: 'artsoul-card-media-object',
                loading: 'lazy',
                decoding: 'async',
                onError: onUnavailable || undefined
            }),
            h('span', { className: 'artsoul-card-media-badge artsoul-card-media-badge-image' }, 'IMAGE')
        );
    }

    function ReactVideoPreview({ artwork, descriptor, onUnavailable = null }) {
        const React = window.React;
        const h = React.createElement;
        const { url, poster } = descriptor;
        const ref = React.useRef(null);
        const [playing, setPlaying] = React.useState(false);
        const [muted, setMuted] = React.useState(true);
        const [label, setLabel] = React.useState('VIDEO');
        const [loaded, setLoaded] = React.useState(false);
        const [started, setStarted] = React.useState(false);
        const [posterFailed, setPosterFailed] = React.useState(false);
        React.useEffect(() => {
            setLoaded(false);
            setStarted(false);
            setPosterFailed(false);
            const video = ref.current;
            const stopClock = bindPreviewStatus(video, setLabel);
            return () => { stopClock(); video.pause(); };
        }, [url]);
        React.useEffect(() => {
            const restore = () => {
                const video = ref.current;
                if (!video) return;
                video.pause();
                setPlaying(false);
                setStarted(false);
                setLoaded(video.readyState >= 1);
                restoreVideoPreview(video);
            };
            window.addEventListener('artsoul:media-previews-restored', restore);
            return () => window.removeEventListener('artsoul:media-previews-restored', restore);
        }, [artwork, url]);
        const toggle = event => {
            stopCardActivation(event);
            const video = ref.current;
            if (!video) return;
            if (video.paused || video.ended) video.play().catch(() => setPlaying(!video.paused && !video.ended));
            else video.pause();
        };
        const syncPlaying = event => setPlaying(!event.currentTarget.paused && !event.currentTarget.ended);
        const toggleMute = event => {
            stopCardActivation(event);
            const video = ref.current;
            if (!video) return;
            togglePreviewMute(video);
            setMuted(video.muted);
        };
        return h('div', { className: 'artsoul-card-media artsoul-card-media-video', 'data-playing': String(playing) },
            h('video', { ref, src: videoPreviewSource(url, poster), className: 'artsoul-card-media-object', preload: 'metadata', playsInline: true,
                poster: posterFailed ? '' : poster, muted, style: { pointerEvents: 'none' },
                onLoadedMetadata: () => setLoaded(true),
                onLoadedData: () => setLoaded(true),
                onPlay: event => {
                    startVideoFromPreview(event.currentTarget, url, poster);
                    pauseOtherMedia(event.currentTarget); syncPlaying(event); setStarted(true);
                },
                onPause: syncPlaying, onEnded: syncPlaying,
                onError: event => {
                    if (!retryVideoPreview(event.currentTarget, url, poster)) onUnavailable?.(event);
                },
                onVolumeChange: event => setMuted(event.currentTarget.muted) }),
            h('span', { className: 'artsoul-card-media-badge' }, label),
            h('div', { className: 'artsoul-card-media-controls', draggable: false,
                onClick: stopCardActivation, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                onTouchStart: stopCardPropagation, onDragStart: stopCardActivation },
                h('button', { type: 'button', className: 'artsoul-media-toggle', 'data-allow-rapid': 'true', 'data-state': playing ? 'playing' : 'paused',
                    'aria-label': `${playing ? 'Pause' : 'Play'} video preview`, draggable: false,
                    onClick: toggle, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                    onTouchStart: stopCardPropagation, onDragStart: stopCardActivation }),
                h('button', { type: 'button', className: 'artsoul-media-mute', 'data-allow-rapid': 'true', 'data-muted': String(muted),
                    'aria-label': `${muted ? 'Unmute' : 'Mute'} video preview`, draggable: false,
                    onClick: toggleMute, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                    onTouchStart: stopCardPropagation, onDragStart: stopCardActivation })
            ),
            poster && !posterFailed && !started
                ? h('img', { src: poster, alt: '', className: 'artsoul-video-poster', loading: 'lazy', decoding: 'async', onError: () => setPosterFailed(true) })
                : (!loaded ? reactMediaLoading(h) : null)
        );
    }

    function ReactAudioPreview({ artwork, url, onUnavailable = null }) {
        const React = window.React;
        const h = React.createElement;
        const ref = React.useRef(null);
        const [playing, setPlaying] = React.useState(false);
        const [muted, setMuted] = React.useState(false);
        const [label, setLabel] = React.useState('AUDIO');
        React.useEffect(() => {
            const audio = ref.current;
            const stopStatus = bindPreviewStatus(audio, setLabel);
            const restore = () => {
                audio.pause();
                setPlaying(false);
            };
            window.addEventListener('artsoul:media-previews-restored', restore);
            return () => {
                window.removeEventListener('artsoul:media-previews-restored', restore);
                stopStatus();
                audio.pause();
            };
        }, [url]);
        const reportPlayError = (audio, error) => {
            if (audio !== ref.current || !audio.paused) return;
            setPlaying(false);
            if (error.name !== 'AbortError') setLabel('Retry');
        };
        const syncPlaying = event => {
            const audio = event.currentTarget;
            setPlaying(!audio.paused && !audio.ended);
        };
        const toggle = event => {
            stopCardActivation(event);
            const audio = ref.current;
            if (!audio) return;
            if (audio.paused || audio.ended) playPreview(audio).catch(error => reportPlayError(audio, error));
            else audio.pause();
        };
        const toggleMute = event => {
            stopCardActivation(event);
            const audio = ref.current;
            if (!audio) return;
            togglePreviewMute(audio, error => reportPlayError(audio, error));
            setMuted(previewMuted(audio));
        };
        return h('div', { className: 'artsoul-card-media' },
            h('div', { className: 'artsoul-card-audio' },
                h('div', { className: 'artsoul-card-audio-label' }, label),
                h('img', { src: '/brand/artsoul-audio-cover-384.webp', alt: '', className: 'artsoul-card-audio-avatar', loading: 'lazy', decoding: 'async', 'data-playing': String(playing) }),
                h('div', { className: 'artsoul-card-media-controls', draggable: false,
                    onClick: stopCardActivation, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                    onTouchStart: stopCardPropagation, onDragStart: stopCardActivation },
                    h('button', { type: 'button', className: 'artsoul-media-toggle', 'data-allow-rapid': 'true', 'data-state': playing ? 'playing' : 'paused',
                        'aria-label': label === 'Retry' ? 'Retry audio preview' : `${playing ? 'Pause' : 'Play'} audio preview`, draggable: false,
                        onClick: toggle, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                        onTouchStart: stopCardPropagation, onDragStart: stopCardActivation }),
                    h('button', { type: 'button', className: 'artsoul-media-mute', 'data-allow-rapid': 'true', 'data-muted': String(muted),
                        'aria-label': `${muted ? 'Unmute' : 'Mute'} audio preview`, draggable: false,
                        onClick: toggleMute, onPointerDown: stopCardPropagation, onMouseDown: stopCardPropagation,
                        onTouchStart: stopCardPropagation, onDragStart: stopCardActivation })
                ),
                h('audio', { ref, crossOrigin: window.ArtSoulStorageImage?.isValidStorageUrl(url) ? 'anonymous' : undefined,
                    src: url, className: 'artsoul-card-audio-element', preload: 'none',
                    onPlay: event => { pauseOtherMedia(event.currentTarget); syncPlaying(event); },
                    onPlaying: syncPlaying, onPause: syncPlaying, onEnded: syncPlaying,
                    onError: onUnavailable || undefined,
                    onVolumeChange: event => setMuted(previewMuted(event.currentTarget)) })
            )
        );
    }

    function ReactCountdown({ artwork = {}, onEnd = null }) {
        const React = window.React;
        const h = React.createElement;
        const endTime = auctionEndTimestamp(artwork);
        const [display, setDisplay] = React.useState(() => countdownInfo(artwork));

        React.useEffect(() => {
            const next = countdownInfo(artwork);
            setDisplay(next);
            if (!next) return undefined;

            return subscribeSecond(now => {
                const label = formatAuctionCountdown(next.endTime, now);
                if (label === 'Ended') {
                    setDisplay(null);
                    onEnd?.(now);
                    return false;
                }
                setDisplay({ endTime: next.endTime, label });
                return true;
            });
        }, [endTime, activeAuctionId(artwork), isMinted(artwork), normalize(artwork.status || artwork.auction_state || artwork.lifecycle_state), onEnd]);

        const current = display?.endTime === endTime ? display : countdownInfo(artwork);
        if (!current) return null;
        const extended = auctionWasExtended(artwork);
        return h('span', {
            className: 'artsoul-card-countdown',
            'data-auction-end': String(endTime),
            role: 'timer',
            'aria-live': 'off',
            'aria-label': countdownAriaLabel(current.label, extended)
        }, extended ? 'Extended / ' + current.label : current.label);
    }

    function ReactCard({ artwork = {}, href = '', onOpen = null, actions = null, onStartAuction = null, respectHidden = true, minimal = false, surface = '', onMediaUnavailable = null }) {
        const React = window.React;
        const h = React.createElement;
        // Only refresh the card at expiry; ordinary second ticks stay local
        // to the countdown and do not rerender media or Saved controls.
        const [, refreshAuctionState] = React.useState(0);
        const [mediaUnavailable, setMediaUnavailable] = React.useState(false);
        React.useEffect(() => setMediaUnavailable(false), [mediaUrl(artwork)]);
        if (respectHidden !== false && isHidden(artwork)) return null;
        if (!hasSafeMedia(artwork) || mediaUnavailable) return isRegistration(artwork) ? registrationCard(h, artwork) : null;

        const status = cardPreviewInfo(artwork);
        const summary = cardSummary(artwork);
        const aura = window.ArtSoulArtworkAura?.(artwork);
        return h('div', {
            className: `artsoul-artwork-card${minimal ? ' artsoul-artwork-card-minimal' : ''}${surface ? ` artsoul-artwork-card-${surface}` : ''}${aura ? ' ' + aura.className : ''}`,
            title: onOpen && !href ? cardDetailsText(artwork) : undefined,
            'aria-label': onOpen && !href ? `Open ${cardDetailsText(artwork).replace(/\n/g, '. ')}` : undefined,
            onClick: onOpen || undefined,
            role: onOpen ? 'button' : undefined,
            tabIndex: onOpen ? 0 : undefined,
            onKeyDown: onOpen ? (event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen(event);
                }
            } : undefined
        },
            h('div', { className: 'artsoul-card-preview' },
                h(ReactMedia, { artwork, onUnavailable: () => {
                    setMediaUnavailable(true);
                    onMediaUnavailable?.(artwork);
                } }),
                href || onOpen ? h(ReactSavedControl, { artwork }) : null
            ),
            h('div', { className: 'artsoul-card-body' },
                h('div', { className: 'artsoul-card-title-row' },
                    h('h3', { className: 'artsoul-card-title' }, h('span', {className:'artsoul-identity-name'}, artwork.title || 'Untitled Artwork'), officialMark(h, artwork, aura)),
                    reactNetworkMarker(h, artwork)),
                h('p', { className: 'artsoul-card-creator' }, h('span', {className:'artsoul-identity-name'}, `Creator: ${creatorLabel(artwork)}`), creatorMark(h, artwork), founderMark(h, aura)),
                h('div', { className: 'artsoul-card-meta' },
                    h('span', { className: `artsoul-card-status artsoul-card-status-${status.key}` }, status.label),
                    h('span', { className: 'artsoul-card-price-label' }, summary.label),
                    h('span', { className: 'artsoul-card-price' },
                        cardPriceMark(summary.value) ? h('img', {
                            src: cardPriceMark(summary.value), className: 'artsoul-card-price-mark',
                            alt: '', 'aria-hidden': 'true'
                        }) : null, h('span', null, summary.value))
                ),
                artwork.pending_auction_sync ? h('p', { className: 'artsoul-card-creator', role: 'status' }, 'Transaction confirmed. Updating auction data.') : null,
                actions ? h('div', { className: 'artsoul-card-actions', onClick: event => event.stopPropagation() }, actions) : null
            ),
            href || onOpen ? h(ReactActionMenu, { artwork }) : null,
            h(ReactCountdown, { artwork, onEnd: refreshAuctionState }),
            href ? h('a', { className: 'artsoul-card-link', href, title: cardDetailsText(artwork),
                'aria-label': `Open ${cardDetailsText(artwork).replace(/\n/g, '. ')}` }) : null,
            aura?.borderLabel && window.ArtSoulAuraCaption?.(h, aura.borderLabel)
        );
    }

    if (!window.__artsoulMediaRestoreBound) {
        window.__artsoulMediaRestoreBound = true;
        function pauseCardPreviews() {
            document.querySelectorAll('.artsoul-card-media video, .artsoul-card-audio-element').forEach(media => {
                if (!media.paused) media.pause();
            });
        }
        window.addEventListener('visibilitychange', () => {
            if (document.hidden) pauseCardPreviews();
        }, true);
        window.addEventListener('pagehide', pauseCardPreviews);
        window.addEventListener('pageshow', (event) => {
            const navigationType = performance.getEntriesByType?.('navigation')?.[0]?.type;
            if (event.persisted || navigationType === 'back_forward') {
                requestAnimationFrame(() => reviveMediaPreviews(document));
            }
        });
    }

    window.addEventListener('click', event => {
        document.querySelectorAll('.artsoul-card-menu[open]').forEach(menu => { if (!menu.contains(event.target)) menu.open = false; });
    });
    window.addEventListener('artsoul:wallet-state-changed', () => {
        document.querySelectorAll('.artsoul-card-menu[open]').forEach(menu => { menu.open = false; });
    });

    window.ArtSoulArtworkCard = {
        officialMark,
        founderMark,
        decorateIdentity,
        createAuraCaption: word => window.ArtSoulAuraCaption?.(cardElement, word),
        createCardElement,
        createMediaElement,
        createNetworkMarker,
        ReactCard,
        ReactMedia,
        ReactSavedControl,
        createSavedControl,
        ReactCountdown,
        cardActionItems,
        creatorLabel,
        formatPrice,
        cardPriceMark,
        networkInfo,
        cardPreviewInfo,
        cardSummary,
        statusInfo,
        auctionEndTimestamp,
        formatAuctionCountdown,
        auctionWasExtended,
        countdownInfo,
        discoveryStatusInfo,
        isListedForSale,
        isHidden,
        identityKeys,
        mediaUrl,
        posterUrl,
        mediaType,
        mediaDescriptor,
        hasSafeMedia,
        isRegistration,
        detailHref,
        videoPreviewSource,
        retryVideoPreview,
        startVideoFromPreview,
        reviveMediaPreviews,
        signalsText,
        toTimestamp
    };
})();
