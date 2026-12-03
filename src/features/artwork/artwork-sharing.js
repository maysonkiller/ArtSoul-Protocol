const ORIGIN = 'https://artsoulprotocol.com';
const text = (value, limit) => Array.from(String(value || '').replace(/\s+/g, ' ').trim()).slice(0, limit).join('');
const amount = value => {
    const raw = String(value ?? '');
    return /^\d{1,20}(?:\.\d{1,18})?$/.test(raw) && /[1-9]/.test(raw) ? raw : '';
};

export function artworkShareIssuer(source) {
    const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) &&
        !/^0x0{40}$/i.test(value) && value.toLowerCase();
    const core = address(source?.core_address);
    const nft = address(source?.nft_address);
    return core && nft && core !== nft ? {core_address:core, nft_address:nft} : null;
}

export function artworkShareDetails(artwork, now = Date.now()) {
    const match = String(artwork?.id || '').match(/^v41:(84532|11155111):([1-9]\d{0,77})$/);
    if (!match || artwork.moderation_hidden === true) return null;
    const [, chain, id] = match;
    const scoped = Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address');
    let url = chain === '84532' ? `${ORIGIN}/artwork/${id}` : `${ORIGIN}/artwork?id=${encodeURIComponent(artwork.id)}`;
    if (scoped) {
        const issuer = artworkShareIssuer(artwork);
        if (!issuer || chain !== '84532' || artwork.chain_id !== 84532 || artwork.artwork_id !== id ||
            BigInt(id) >= 2n ** 256n || artwork.moderation_hidden !== false ||
            typeof artwork.transaction_hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(artwork.transaction_hash) ||
            !Number.isSafeInteger(artwork.block_number) || artwork.block_number < 1 ||
            !Number.isSafeInteger(artwork.registration_log_index) || artwork.registration_log_index < 0) return null;
        url += `?${new URLSearchParams(issuer)}`;
    }
    const creator = text(artwork.creator_name, 80) ||
        (/^0x[a-f0-9]{40}$/i.test(artwork.creator || '') ? `${artwork.creator.slice(0,6)}…${artwork.creator.slice(-4)}` : 'Artist');
    const title = text(artwork.title, 120) || `Artwork #${id}`;
    const network = chain === '84532' ? 'Base Sepolia testnet' : 'Ethereum Sepolia testnet';
    let state = 'Digital artwork', priceLabel = '', price = '';
    const end = Date.parse(artwork.auction_end_time);
    if (scoped) {
        state = artwork.minted === true ? 'Art NFT' : 'Digital artwork';
    } else if (artwork.status === 'for_sale' && artwork.minted) {
        state = 'NFT for sale'; priceLabel = 'Price'; price = amount(artwork.sale_price);
    } else if (artwork.minted) {
        state = 'Art NFT'; priceLabel = 'Floor'; price = amount(artwork.canonical_floor);
    } else if (artwork.status === 'auction' && Number.isFinite(end) && end > now) {
        state = 'Live art auction';
        price = amount(artwork.current_bid);
        priceLabel = price ? 'Current bid' : 'Starting price';
        price ||= amount(artwork.start_price);
    } else if (artwork.status === 'settlement_pending') {
        state = 'Artwork awaiting settlement';
    } else if (['auction', 'awaiting_end', 'defaulted'].includes(artwork.status)) {
        state = 'Artwork / auction ended';
    }
    const context = [state, price && `${priceLabel}: ${price} test ETH`, network].filter(Boolean).join(' / ');
    // Bound user-controlled text conservatively, including two-column characters.
    const draft = `“${text(title, 32)}” by ${text(creator, 20)}\n${context}\nArtSoul Protocol`;
    return {title, creator, url, context, draft, imageAlt:`${title} — ${creator}`};
}

export function artworkShareIntent(artwork, origin = ORIGIN) {
    const details = artworkShareDetails(artwork);
    if (!details) return '';
    const target = new URL(details.url);
    const url = new URL(target.pathname + target.search, origin).href;
    return `https://x.com/intent/tweet?${new URLSearchParams({text:details.draft,url})}`;
}
