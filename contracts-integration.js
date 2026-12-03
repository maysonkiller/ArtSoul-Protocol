// ArtSoul V4.1 smart contract integration
// Frontend action adapter for auction-first lazy mint protocol.

import { ethers } from '/assets/ethers-6.17.0.min.js';
import { donationMessageState } from './src/features/artwork/donation-message.js';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

// V4.1 deployments are intentionally configured after deployment.
// Runtime pages may set window.ARTSOUL_CONTRACTS before this module loads.
const DEFAULT_CONTRACTS = {
    baseSepolia: {
        core: ZERO_ADDRESS,
        nft: ZERO_ADDRESS,
        projectNFT: ZERO_ADDRESS,
        chainId: 84532
    },
    sepolia: {
        core: ZERO_ADDRESS,
        nft: ZERO_ADDRESS,
        projectNFT: ZERO_ADDRESS,
        chainId: 11155111
    }
};

function normalizeAddress(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : ZERO_ADDRESS;
}

function buildContractConfig(overrides = {}) {
    return Object.fromEntries(
        Object.entries(DEFAULT_CONTRACTS).map(([network, defaults]) => {
            const override = overrides?.[network] || {};
            return [network, {
                ...defaults,
                core: normalizeAddress(override.core ?? defaults.core),
                nft: normalizeAddress(override.nft ?? defaults.nft),
                projectNFT: normalizeAddress(override.projectNFT ?? defaults.projectNFT)
            }];
        })
    );
}

function formatTransactionError(error, fallback = 'The transaction could not be completed. Please try again.') {
    const nodes = [error];
    const seen = new Set();
    const messages = [];
    const reasons = [];
    const codes = [];
    for (let i = 0; i < nodes.length && seen.size < 12; i += 1) {
        const item = nodes[i];
        if (!item || typeof item !== 'object' || seen.has(item)) continue;
        seen.add(item);
        codes.push(String(item.code || '').toUpperCase());
        reasons.push(...[
            item.reason,
            item.revert?.name ? `Contract rejected the transaction: ${item.revert.name}` : ''
        ].filter(value => typeof value === 'string' && value.trim()));
        messages.push(...[item.shortMessage, item.details, item.message]
            .filter(value => typeof value === 'string' && value.trim()));
        nodes.push(item.cause, item.error, item.info?.error, item.data);
    }
    const combined = [...reasons, ...messages].join(' | ').toLowerCase();

    if (codes.includes('ACTION_REJECTED') || codes.includes('4001') || combined.includes('user rejected') || combined.includes('user denied')) {
        return 'Transaction was rejected in your wallet.';
    }
    if (/insufficient funds|insufficient gas|not enough funds|outoffunds/.test(combined)) {
        return 'Not enough testnet ETH to cover the transaction and gas.';
    }
    if (combined.includes('nonce too low') || combined.includes('replacement transaction underpriced')) {
        return 'Your wallet has a pending or out-of-sync transaction. Wait for it to clear, then try again.';
    }
    if (combined.includes('unsupported network') || combined.includes('wrong network') || combined.includes('network changed')) {
        return 'The wallet network changed or is unsupported. Switch back to the artwork network and try again.';
    }

    const usefulMessage = [
        ...reasons,
        ...messages.filter(message => /^execution reverted:\s*\S/i.test(message)),
        ...messages
    ].find(message => !/missing revert data|call_exception|unknown error|internal json-rpc error/i.test(message));
    if (!usefulMessage) return fallback;

    return usefulMessage
        .replace(/^execution reverted(?::\s*)?/i, 'Transaction reverted: ')
        .replace(/\b(?:URL|Request body|Request arguments|Contract Call|Details|Version):[\s\S]*$/i, '')
        .replace(/\s*\(action=.*$/i, '')
        .replace(/\s+/g, ' ')
        .trim().slice(0, 240) || fallback;
}

// Wallet methods that pop an approval sheet. On the external-mobile core path
// the wallet app must be foregrounded (the deep-link handoff owned by
// window.requestArtSoulWalletProvider) or the request sits on the WalletConnect
// relay with no prompt and the action hangs — the tx promise never settles, so
// the button stays disabled. ethers dispatches these on the RAW provider, which
// bypasses that handoff; route only these through the shared router. Reads stay
// on the raw provider so gas/nonce/chain routing is unchanged, and desktop or
// injected providers fall through untouched inside the router. A wallet may
// return an unsigned inner call for a relayed transaction hash. Recover that
// read from the chain, without changing the approved send or inventing fields.
const WALLET_APPROVAL_METHODS = new Set([
    'eth_sendtransaction',
    'eth_signtransaction',
    'personal_sign',
    'eth_sign',
    'eth_signtypeddata',
    'eth_signtypeddata_v1',
    'eth_signtypeddata_v3',
    'eth_signtypeddata_v4'
]);

const SUPPORTED_DELEGATION_MANAGER = '0xdb9b1e94b5b69df7e401ddbede43491141047db3';
const SUPPORTED_DELEGATOR_CODE = '0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b';

function matchesWalletCall(transaction, canonical) {
    try {
        const sameAddress = (a, b) => ethers.getAddress(a) === ethers.getAddress(b);
        const input = transaction.input ?? transaction.data ?? '0x';
        const value = BigInt(transaction.value ?? 0);
        if (sameAddress(canonical.from, transaction.from) &&
            sameAddress(canonical.to, transaction.to) &&
            BigInt(canonical.value ?? 0) === value &&
            canonical.input?.toLowerCase() === input.toLowerCase()) return true;

        // Recover only the observed, revert-on-failure single-call relay.
        // TRY/batch/unknown envelopes cannot prove inner success from status 1.
        if (!sameAddress(canonical.to, SUPPORTED_DELEGATION_MANAGER) ||
            BigInt(canonical.value ?? 0) !== 0n) return false;
        const relay = new ethers.Interface([
            'function redeemDelegations(bytes[] permissionContexts,bytes32[] modes,bytes[] executionCallDatas)'
        ]);
        const [contexts, modes, executions] = relay.decodeFunctionData('redeemDelegations', canonical.input);
        if (contexts.length !== 1 || modes.length !== 1 || executions.length !== 1 ||
            modes[0] !== ethers.ZeroHash) return false;
        const [delegations] = ethers.AbiCoder.defaultAbiCoder().decode([
            'tuple(address delegate,address delegator,bytes32 authority,tuple(address enforcer,bytes terms,bytes args)[] caveats,uint256 salt,bytes signature)[]'
        ], contexts[0]);
        if (delegations.length !== 1) return false;
        const root = delegations[0];
        if (!sameAddress(root.delegator, transaction.from) ||
            BigInt(root.authority) !== ethers.MaxUint256 ||
            (!sameAddress(root.delegate, canonical.from) &&
                !sameAddress(root.delegate, '0x0000000000000000000000000000000000000a11'))) return false;
        return executions[0].toLowerCase() === ethers.solidityPacked(
            ['address', 'uint256', 'bytes'], [transaction.to, value, input]
        ).toLowerCase();
    } catch {
        return false;
    }
}

function wrapProviderForWalletApprovals(rawProvider) {
    if (!rawProvider?.request || typeof window === 'undefined') {
        return rawProvider;
    }
    return new Proxy(rawProvider, {
        get(target, prop, receiver) {
            if (prop === 'request') {
                return async (args) => {
                    const method = String(args?.method || '').toLowerCase();
                    if (WALLET_APPROVAL_METHODS.has(method) &&
                        typeof window.requestArtSoulWalletProvider === 'function') {
                        return window.requestArtSoulWalletProvider(target, args);
                    }
                    if (method === 'eth_gettransactionbyhash') {
                        const transaction = await target.request(args);
                        if (!transaction || (transaction.r && transaction.s)) return transaction;
                        // ethers 6.7 cannot parse the wallet's synthetic unsigned
                        // call. Null means still pending; a failed read must never
                        // cause a resend or a fabricated confirmation.
                        try {
                            const chainId = Number(await target.request({method: 'eth_chainId'}));
                            if (chainId !== 84532) return transaction;
                            const network = window.ArtSoulBaseSepolia;
                            const hash = args.params?.[0];
                            if (network?.chainId !== chainId || typeof network.rpc !== 'function' ||
                                !/^0x[0-9a-f]{64}$/i.test(hash)) return null;
                            const canonical = await network.rpc('eth_getTransactionByHash', [hash]);
                            if (!canonical || canonical.hash?.toLowerCase() !== hash.toLowerCase() ||
                                Number(canonical.chainId) !== chainId ||
                                !/^0x[0-9a-f]{64}$/i.test(canonical.r) ||
                                !/^0x[0-9a-f]{64}$/i.test(canonical.s) ||
                                !matchesWalletCall(transaction, canonical)) return null;
                            if (canonical.to?.toLowerCase() === SUPPORTED_DELEGATION_MANAGER) {
                                // DEFAULT semantics belong to the delegated account's
                                // implementation. Verify it at the mined block, not now.
                                if (!canonical.blockNumber) return null;
                                const code = await network.rpc('eth_getCode', [transaction.from, canonical.blockNumber]);
                                if (code?.toLowerCase() !== SUPPORTED_DELEGATOR_CODE) return null;
                            }
                            if (Number(await target.request({method: 'eth_chainId'})) !== chainId) return null;
                            return canonical;
                        } catch {
                            return null;
                        }
                    }
                    return target.request(args);
                };
            }
            // Read through to the target so provider getters (session, chainId,
            // connected, ...) evaluate with the real provider as `this`.
            const value = target[prop];
            return typeof value === 'function' ? value.bind(target) : value;
        }
    });
}

const CONTRACTS = buildContractConfig(globalThis.ARTSOUL_CONTRACTS);

// Only this receipt-verified Base Sepolia pair uses the ordinary market ABI.
// The public catalog remains on its configured deployment.
const ORDINARY_ISSUER = Object.freeze({
    core_address: '0xc4b756b6e3714e4bab6e7dd4965400f390403cd2',
    nft_address: '0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c'
});
const ORDINARY_CORE_ABI = [
    'function nft() view returns (address)',
    'function paused() view returns (bool)',
    'function works(uint256) view returns (address creator,string metadataURI,uint256 activeAuction,uint256 floor)',
    'function auctions(uint256) view returns (uint256 artworkId,uint256 startPrice,uint256 originalEnd,uint256 end,uint256 deadline,address highestBidder,uint256 price,uint256 deposit,uint8 state,address firstCollector)',
    'function registerArtwork(string) returns (uint256)',
    'function createAuction(uint256,uint256,uint256) returns (uint256)',
    'function minimumBid(uint256) view returns (uint256)',
    'function requiredDepositForBid(uint256) pure returns (uint256)',
    'function dueAuctionAction(uint256) view returns (uint8)',
    'function placeBid(uint256,uint256) payable',
    'function closeAuction(uint256)',
    'function settleAuction(uint256) payable returns (uint256)',
    'function finalizeDefault(uint256)',
    'function credits(address) view returns (uint256)',
    'event CreditWithdrawn(address indexed creditor,uint256 amount)',
    'function withdraw()',
    'event ArtworkRegistered(uint256 indexed artworkId,address indexed creator,string metadataURI)',
    'event AuctionOpened(uint256 indexed auctionId,uint256 indexed artworkId,uint256 startPrice,uint256 end)',
    'event BidAccepted(uint256 indexed auctionId,address indexed bidder,uint256 price,uint256 deposit)',
    'event AuctionExtended(uint256 indexed auctionId,uint256 oldEnd,uint256 newEnd)',
    'event AuctionClosed(uint256 indexed auctionId,address indexed winner,uint256 deadline)',
    'event AuctionSettled(uint256 indexed auctionId,uint256 indexed artworkId,uint256 tokenId,uint256 price)',
    'event AuctionDefaulted(uint256 indexed auctionId,address indexed winner,uint256 deposit)'
];

const NFT_ABI = [
    'event SettledArtworkIssued(uint256 indexed auctionId,uint256 indexed artworkId,uint256 indexed tokenId,address creator,address firstCollector)',
    'function totalSupply() view returns (uint256)',
    'function ownerOf(uint256 tokenId) view returns (address)',
    'function tokenURI(uint256 tokenId) view returns (string)',
    'function approve(address to, uint256 tokenId)',
    'function getApproved(uint256 tokenId) view returns (address)',
    'function isApprovedForAll(address owner, address operator) view returns (bool)',
    'function tokenCreator(uint256 tokenId) view returns (address)',
    'function tokenToArtwork(uint256 tokenId) view returns (uint256)',
    'function artworkToToken(uint256 artworkId) view returns (uint256)',
    'function royaltyInfo(uint256 tokenId, uint256 salePrice) view returns (address receiver, uint256 royaltyAmount)'
];

const CORE_ABI = [
    'function registerArtwork(string metadataURI) returns (uint256)',
    'function createAuction(uint256 artworkId, uint256 startPrice, uint256 duration) returns (uint256)',
    'function placeBid(uint256 auctionId, uint256 bidAmount) payable',
    'function endAuction(uint256 auctionId)',
    'function settleAuction(uint256 auctionId) payable',
    'function claimSettlementDefault(uint256 auctionId)',
    'function withdraw()',
    'function listResale(uint256 tokenId, uint256 price)',
    'function cancelResale(uint256 tokenId)',
    'function buyResale(uint256 tokenId) payable',
    'function artworks(uint256 artworkId) view returns (address creator, string metadataURI, bool minted, uint256 canonicalFloor, uint256 tokenId, uint256 activeAuctionId)',
    'function auctions(uint256 auctionId) view returns (uint256 artworkId, address creator, uint256 startPrice, uint256 duration, uint256 originalEndTime, uint256 endTime, uint256 totalExtension, uint256 highestBid, address highestBidder, uint256 depositLocked, uint256 settlementDeadline, uint8 status)',
    'function resaleListings(uint256 tokenId) view returns (address seller, uint256 price, bool active)',
    'function tokenToArtwork(uint256 tokenId) view returns (uint256)',
    'function pendingWithdrawals(address user) view returns (uint256)',
    'function projectEligibilityHash(address user) view returns (bytes32)',
    'function projectNFTMinted(address user) view returns (bool)',
    'function minimumBid(uint256 auctionId) view returns (uint256)',
    'function requiredDepositForBid(uint256 bidAmount) pure returns (uint256)',
    'function treasury() view returns (address)',
    'function owner() view returns (address)',
    'function paused() view returns (bool)',
    'function DEPOSIT_BPS() view returns (uint256)',
    'function PLATFORM_FEE_BPS() view returns (uint256)',
    'function ARTIST_ROYALTY_BPS() view returns (uint256)',
    'function MIN_DEPOSIT() view returns (uint256)',
    'function MIN_BID_INCREMENT_ABSOLUTE() view returns (uint256)',
    'function MIN_BID_INCREMENT_BPS() view returns (uint256)',
    'function AUCTION_DURATION_24H() view returns (uint256)',
    'function AUCTION_DURATION_36H() view returns (uint256)',
    'function AUCTION_DURATION_48H() view returns (uint256)',
    'function SETTLEMENT_WINDOW() view returns (uint256)',
    'function ANTI_SNIPING_WINDOW() view returns (uint256)',
    'function ANTI_SNIPING_EXTENSION() view returns (uint256)',
    'function MAX_TOTAL_EXTENSION() view returns (uint256)',
    'event ArtworkRegistered(uint256 indexed artworkId, address indexed creator, string metadataURI)',
    'event AuctionCreated(uint256 indexed auctionId, uint256 indexed artworkId, address indexed creator, uint256 startPrice, uint256 duration, uint256 endTime, uint256 chainId)',
    'event BidPlaced(uint256 indexed auctionId, address indexed bidder, uint256 bidAmount, uint256 depositAmount)',
    'event BidDepositWithdrawn(uint256 indexed auctionId, address indexed bidder, uint256 amount)',
    'event AuctionExtended(uint256 indexed auctionId, uint256 oldEndTime, uint256 newEndTime)',
    'event AuctionEnded(uint256 indexed auctionId, address indexed winner, uint256 winningBid, uint256 settlementDeadline)',
    'event SettlementCompleted(uint256 indexed auctionId, uint256 indexed artworkId, address indexed winner, uint256 finalPrice, uint256 tokenId)',
    'event SettlementDefaulted(uint256 indexed auctionId, address indexed winner, uint256 artistAmount, uint256 platformAmount)',
    'event CanonicalFloorUpdated(uint256 indexed artworkId, uint256 indexed tokenId, uint256 floorPrice)',
    'event ResaleListed(uint256 indexed tokenId, address indexed seller, uint256 price)',
    'event ResaleCompleted(uint256 indexed tokenId, address indexed seller, address indexed buyer, uint256 price, uint256 royaltyAmount, uint256 platformFee)',
    'event ProjectNFTEligibilityAchieved(address indexed user, bytes32 eligibilityHash)',
    'event ProjectNFTMinted(address indexed user, uint256 indexed tokenId, bytes32 eligibilityHash)'
];

// AuctionStatus in ArtSoulCore: None, Active, SettlementPending, Settled,
// Defaulted. An absent auction must never become another kind of identifier.
const AUCTION_STATUS_NONE = 0;

class ArtSoulContracts {
    constructor() {
        this.provider = null;
        this.signer = null;
        this.nftContract = null;
        this.coreContract = null;
        this.marketplaceContract = null; // Compatibility alias for active pages.
        this.currentNetwork = null;
        this.ordinaryIssuer = null;
    }

    isConfiguredPrototype() {
        const { core, nft } = CONTRACTS.baseSepolia;
        return core.toLowerCase() === '0x43368f7e2d5f11f4b7e11928d66d3f4a5a4e4cef' &&
            nft.toLowerCase() === '0xf061f70503c37cf2196a28f4785e524d0fb32538';
    }

    getConfiguredOrdinaryIssuer(networkKey = 'baseSepolia') {
        const addresses = CONTRACTS[networkKey];
        const coreMatches = addresses.core.toLowerCase() === ORDINARY_ISSUER.core_address;
        const nftMatches = addresses.nft.toLowerCase() === ORDINARY_ISSUER.nft_address;
        if (!coreMatches && !nftMatches) return null;
        if (networkKey !== 'baseSepolia' || !coreMatches || !nftMatches || !this.isZeroAddress(addresses.projectNFT)) {
            throw new Error('The configured artwork contracts do not match the verified testnet pair.');
        }
        return ORDINARY_ISSUER;
    }

    async init(provider, { passiveWallet } = {}) {
        try {
            this.provider = new ethers.BrowserProvider(wrapProviderForWalletApprovals(provider));
            const network = await this.provider.getNetwork();
            const chainId = Number(network.chainId);

            let networkKey = null;
            if (chainId === CONTRACTS.baseSepolia.chainId) {
                networkKey = 'baseSepolia';
            } else if (chainId === CONTRACTS.sepolia.chainId) {
                networkKey = 'sepolia';
            } else {
                throw new Error(`Unsupported network. Please switch to Base Sepolia (${CONTRACTS.baseSepolia.chainId})`);
            }

            this.currentNetwork = networkKey;
            if (passiveWallet) {
                // listAccounts only uses eth_accounts. Unlike getSigner it
                // cannot open a connection prompt if the account disappeared.
                const signers = await this.provider.listAccounts();
                this.signer = signers.find(signer =>
                    signer.address.toLowerCase() === passiveWallet.toLowerCase());
                if (!this.signer) throw new Error('The selected wallet is no longer connected.');
            } else {
                this.signer = await this.provider.getSigner();
            }

            const addresses = CONTRACTS[this.currentNetwork];
            const issuer = this.getConfiguredOrdinaryIssuer(networkKey);
            this.validateConfiguredAddresses(addresses, issuer);
            const nft = new ethers.Contract(addresses.nft, issuer ? [...NFT_ABI, 'function core() view returns (address)'] : NFT_ABI, this.signer);
            const core = new ethers.Contract(addresses.core, issuer ? ORDINARY_CORE_ABI : CORE_ABI, this.signer);
            if (issuer) {
                const [pairedNft, pairedCore] = await Promise.all([core.nft(), nft.core()]);
                if (pairedNft.toLowerCase() !== issuer.nft_address || pairedCore.toLowerCase() !== issuer.core_address) {
                    throw new Error('The on-chain artwork contracts do not match the verified testnet pair.');
                }
            }
            this.nftContract = nft;
            this.coreContract = core;
            this.ordinaryIssuer = issuer;
            this.marketplaceContract = this.coreContract;

            console.log('ArtSoul V4.1 contracts initialized on', this.currentNetwork);
            return true;
        } catch (error) {
            this.ordinaryIssuer = this.nftContract = this.coreContract = this.marketplaceContract = null;
            console.error('Contract initialization failed:', error);
            throw error;
        }
    }

    isReady() {
        return Boolean(this.coreContract);
    }

    ensureCore() {
        if (!this.coreContract) {
            throw new Error('Contracts not initialized');
        }
    }

    async ensureBaseSepoliaWrite() {
        if (typeof window.ensureArtSoulWriteNetwork !== 'function') {
            throw new Error('This action requires Base Sepolia.');
        }

        if (await window.ensureArtSoulWriteNetwork() === false) {
            throw new Error('This action requires Base Sepolia.');
        }
        const rawProvider = await window.web3Modal?.getWalletProvider?.() || window.ethereum;
        if (!rawProvider?.request) {
            throw new Error('This action requires Base Sepolia.');
        }

        const networkProbe = new ethers.BrowserProvider(rawProvider);
        const network = await networkProbe.getNetwork();
        if (Number(network.chainId) !== CONTRACTS.baseSepolia.chainId) {
            throw new Error('This action requires Base Sepolia.');
        }

        // A reconnect or account change can keep the same chain. Rebuild from
        // the current provider so writes cannot retain the previous signer.
        await this.init(rawProvider);
        if (this.currentNetwork !== 'baseSepolia') {
            throw new Error('This action requires Base Sepolia.');
        }
    }

    isZeroAddress(address) {
        return !address || address.toLowerCase() === ZERO_ADDRESS;
    }

    validateConfiguredAddresses(addresses, issuer) {
        const keys = issuer ? ['core', 'nft'] : ['core', 'nft', 'projectNFT'];
        const missing = keys.filter(key => this.isZeroAddress(addresses[key]));
        if (missing.length) {
            throw new Error(`V4.1 contract addresses not configured: ${missing.join(', ')}`);
        }

        const invalid = keys.filter(key => !ethers.isAddress(addresses[key]));
        if (invalid.length) {
            throw new Error(`Invalid V4.1 contract addresses: ${invalid.join(', ')}`);
        }
    }

    formatEth(value) {
        return ethers.formatEther(value || 0n);
    }

    parseEth(value) {
        return ethers.parseEther(value.toString());
    }

    async waitForEvent(receipt, eventName, core = this.coreContract) {
        const address = (await core.getAddress()).toLowerCase();
        let matched = null;
        for (const log of receipt.logs) {
            if (log.address?.toLowerCase() !== address) continue;
            try {
                const parsed = core.interface.parseLog(log);
                if (parsed?.name === eventName) {
                    if (matched) return null;
                    matched = parsed;
                }
            } catch {
                // Other events from this Core can have a different ABI.
            }
        }
        return matched;
    }

    normalizeDuration(duration) {
        const value = Number(duration);
        const allowedSeconds = {
            24: 24 * 60 * 60,
            36: 36 * 60 * 60,
            48: 48 * 60 * 60
        };

        if ([allowedSeconds[24], allowedSeconds[36], allowedSeconds[48]].includes(value)) {
            return value;
        }

        if (allowedSeconds[value]) {
            return allowedSeconds[value];
        }

        // Legacy pages used "3" for a three-day V4 auction.
        // V4.1 supports only 24h/36h/48h, so legacy calls are safely mapped to 24h.
        return allowedSeconds[24];
    }

    auctionStatusName(status) {
        const names = this.ordinaryIssuer
            ? ['none', 'active', 'settlement_pending', 'ended_no_bids', 'settled', 'defaulted', 'runner_up_offer']
            : ['none', 'active', 'settlement_pending', 'settled', 'defaulted'];
        return names[Number(status)] || 'unknown';
    }

    async getArtworkStruct(artworkId) {
        this.ensureCore();
        if (this.ordinaryIssuer) {
            const [work, tokenId] = await Promise.all([
                this.coreContract.works(artworkId), this.nftContract.artworkToToken(artworkId)
            ]);
            return {creator:work.creator, metadataURI:work.metadataURI, minted:tokenId !== 0n,
                canonicalFloor:work.floor, tokenId, activeAuctionId:work.activeAuction};
        }
        return await this.coreContract.artworks(artworkId);
    }

    async getAuctionStruct(auctionId, block = {}) {
        this.ensureCore();
        if (!this.ordinaryIssuer) return this.coreContract.auctions(auctionId);
        const row = await this.coreContract.auctions(auctionId, block);
        return { artworkId: row.artworkId, startPrice: row.startPrice, originalEndTime: row.originalEnd,
            endTime: row.end, settlementDeadline: row.deadline, highestBidder: row.highestBidder,
            highestBid: row.price, depositLocked: row.deposit, status: row.state,
            totalExtension: row.end - row.originalEnd, duration: null };
    }

    checkWalletIssuer(options, core, write = false) {
        if (core !== this.coreContract) throw new Error('The active contract changed. Review the action again.');
        const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
        const scoped = this.ordinaryIssuer || options.expectedCoreAddress !== undefined || options.expectedNftAddress !== undefined;
        if (scoped && (!address(options.expectedCoreAddress) || address(options.expectedCoreAddress) !== address(core.target) ||
             !address(options.expectedNftAddress) || address(options.expectedNftAddress) !== address(this.nftContract?.target))) {
            throw new Error('Review the artwork on its issuing contract pair.');
        }
        if (this.ordinaryIssuer && write && (!address(options.expectedWallet) || Number(options.expectedChainId) !== 84532)) {
            throw new Error('Review the connected wallet and network before submitting.');
        }
    }

    checkAuctionIssuer(options, auction, core, write = false) {
        this.checkWalletIssuer(options, core, write);
        if ((this.ordinaryIssuer && write || options.expectedArtworkId !== undefined) &&
            String(options.expectedArtworkId) !== String(auction.artworkId)) throw new Error('Review the artwork for this auction.');
    }

    remainingAuctionPayment(auction) {
        return auction.highestBid > auction.depositLocked ? auction.highestBid - auction.depositLocked : 0n;
    }

    async resolveAuctionId(id, options = {}) {
        this.ensureCore();
        const idType = options.idType ?? 'auction';
        if (idType !== 'auction' && idType !== 'artwork') {
            throw new Error('Unknown auction id type');
        }
        const rawId = BigInt(id.toString());
        if (rawId <= 0n || rawId >= 2n ** 256n) throw new Error('Invalid auction identifier');

        // Separate counters can contain the same number for DIFFERENT artworks.
        // Callers must name their namespace; state and RPC failures never change it.
        if (idType === 'artwork') {
            const artwork = await this.getArtworkStruct(rawId);
            const auctionId = BigInt(artwork.activeAuctionId || 0);
            if (auctionId === 0n) throw new Error('No active auction found for this artwork');
            const auction = await this.getAuctionStruct(auctionId);
            if (Number(auction.status) === AUCTION_STATUS_NONE) throw new Error('Auction not found');
            if (BigInt(auction.artworkId) !== rawId) {
                throw new Error('The auction does not belong to the requested artwork');
            }
            return auctionId;
        }
        const auction = await this.getAuctionStruct(rawId);
        if (Number(auction.status) === AUCTION_STATUS_NONE) throw new Error('Auction not found');
        return rawId;
    }

    async resolveTokenId(id, options = {}) {
        this.ensureCore();
        const idType = options.idType ?? 'token';
        if (idType !== 'token' && idType !== 'artwork') throw new Error('Unknown token id type');
        const rawId = BigInt(id.toString());
        if (rawId <= 0n || rawId >= 2n ** 256n) throw new Error('Invalid token identifier');

        if (idType === 'artwork') {
            const artwork = await this.getArtworkStruct(rawId);
            const tokenId = BigInt(artwork.tokenId || 0);
            if (!artwork.minted || tokenId === 0n) {
                throw new Error('NFT is not minted yet. Complete settlement first.');
            }
            return tokenId;
        }

        const owner = await this.nftContract.ownerOf(rawId);
        if (this.isZeroAddress(owner)) throw new Error('NFT not found');
        return rawId;
    }

    async registerArtwork(metadataURI, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        await this.assertExpectedWallet(options);
        const core = this.coreContract;
        const issuer = this.ordinaryIssuer;
        if (issuer) this.assertOrdinaryPublicationScope(options);
        const assertCore = () => {
            if (this.coreContract !== core || (options.expectedCoreAddress &&
                String(core.target || '').toLowerCase() !== options.expectedCoreAddress.toLowerCase())) {
                throw new Error('The artwork contract changed. Review the action again.');
            }
            options.assertCurrent?.();
        };
        assertCore();
        if (options.beforeSubmit) {
            await options.beforeSubmit();
            await this.assertExpectedWallet(options);
            assertCore();
        }
        const tx = await core.registerArtwork(metadataURI);
        console.log('Registering artwork...', tx.hash);
        try {
            await options.onSubmitted?.(tx.hash);
        } catch (error) {
            console.warn('Register submission persistence failed:', error);
        }
        const receipt = await tx.wait();
        const event = await this.waitForEvent(receipt, 'ArtworkRegistered', core);
        if (issuer && (Number(receipt.status) !== 1 || event?.args?.creator?.toLowerCase() !== options.expectedWallet.toLowerCase() ||
            event?.args?.metadataURI !== metadataURI)) throw new Error('The registration receipt did not confirm the requested artwork.');
        const artworkId = event?.args?.artworkId?.toString() || null;
        return { artworkId, txHash: tx.hash };
    }

    async uploadArtwork(ipfsHash, metadataURI, _fileHash = '', _price = '', options = {}) {
        // Compatibility wrapper: V4.1 stores canonical metadata URI on-chain.
        const canonicalMetadataURI = metadataURI || ipfsHash;
        return await this.registerArtwork(canonicalMetadataURI, options);
    }

    async createAuction(artworkId, startingPriceEth, duration, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const startPrice = this.parseEth(startingPriceEth);
        const durationSeconds = this.normalizeDuration(duration);
        await this.assertExpectedWallet(options);
        const issuer = this.ordinaryIssuer;
        if (issuer) this.assertOrdinaryPublicationScope(options);
        const core = this.coreContract;
        await this.recheckReviewedAuction(options, core);
        const tx = await core.createAuction(artworkId, startPrice, durationSeconds);
        console.log('Creating V4.1 auction...', tx.hash);
        await this.notifyAuctionSubmitted(options, tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        if (issuer) {
            const event = await this.waitForEvent(receipt, 'AuctionOpened', core);
            if (event?.args?.artworkId !== BigInt(artworkId) || event.args.startPrice !== startPrice) {
                throw new Error('The auction receipt did not confirm the requested artwork and price.');
            }
        } else {
            await this.publishAuctionReceipt(receipt, 'AuctionCreated', {artworkId});
        }
        return receipt?.hash || tx.hash;
    }

    async recheckReviewedAuction(options, core) {
        if (!options.beforeSubmit) return;
        await options.beforeSubmit();
        await this.assertExpectedWallet(options);
        this.checkWalletIssuer(options, core, true);
        options.assertCurrent?.();
    }

    async notifyAuctionSubmitted(options, hash) {
        try {
            await options.onSubmitted?.(hash);
        } catch (error) {
            console.warn('Auction submission notification failed:', error);
        }
    }

    assertOrdinaryPublicationScope(options) {
        const issuer = this.ordinaryIssuer;
        if (!ethers.isAddress(options.expectedWallet || '') || Number(options.expectedChainId) !== 84532 ||
            options.expectedCoreAddress?.toLowerCase() !== issuer.core_address || options.expectedNftAddress?.toLowerCase() !== issuer.nft_address) {
            throw new Error('Review the wallet, network and both artwork contracts before publishing.');
        }
    }

    async waitForConfirmedTransaction(tx) {
        try {
            const receipt = await tx.wait();
            if (!receipt) throw new Error('Transaction confirmation is unavailable.');
            if (Number(receipt.status) !== 1) throw new Error('Transaction reverted.');
            return receipt;
        } catch (error) {
            // A gas-only replacement is the same reviewed action. Cancellation
            // or a replacement with different calldata must never be success.
            const replacement = error.replacement;
            if (error.code === 'TRANSACTION_REPLACED' && !error.cancelled &&
                error.reason === 'repriced' && replacement &&
                replacement.to?.toLowerCase() === tx.to?.toLowerCase() &&
                replacement.data === tx.data && String(replacement.value) === String(tx.value) &&
                Number(error.receipt?.status) === 1) return error.receipt;
            throw error;
        }
    }

    async assertExpectedWallet(options = {}) {
        if (!options.expectedWallet && !options.expectedChainId) return;
        const provider = await window.web3Modal?.getWalletProvider?.();
        if (!provider?.request) throw new Error('Reconnect your wallet and review the action again.');
        const [accounts, chainId] = await Promise.all([
            provider.request({method: 'eth_accounts'}), provider.request({method: 'eth_chainId'})
        ]);
        if (options.expectedWallet && String(accounts?.[0]).toLowerCase() !== options.expectedWallet.toLowerCase()) {
            throw new Error('The wallet changed. Review the action again.');
        }
        if (options.expectedWallet && this.signer?.getAddress &&
            (await this.signer.getAddress()).toLowerCase() !== options.expectedWallet.toLowerCase()) {
            throw new Error('The wallet changed. Review the action again.');
        }
        if (options.expectedChainId && Number(chainId) !== Number(options.expectedChainId)) {
            throw new Error('The network changed. Review the action again.');
        }
    }

    async getRequiredBidDeposit(bidAmountEth) {
        this.ensureCore();
        return await this.coreContract.requiredDepositForBid(this.parseEth(bidAmountEth));
    }

    async publishAuctionReceipt(receipt, eventName, context = {}) {
        try {
            // The browser's prototype receipt cache uses bare artwork and auction numbers.
            if (this.ordinaryIssuer) return;
            if (!receipt || Number(receipt.status) !== 1) return;
            const event = await this.waitForEvent(receipt, eventName);
            if (!event) return;
            const args = event.args;
            const kind = {AuctionCreated: 'created', AuctionEnded: 'ended', SettlementDefaulted: 'defaulted', SettlementCompleted: 'settled'}[eventName];
            if (!kind) return;
            window.ArtSoulDB?.recordConfirmedAuction?.({
                chain_id: 84532,
                artwork_id: String(args.artworkId ?? context.artworkId),
                auction_id: String(args.auctionId),
                transaction_hash: receipt.hash,
                block_number: Number(receipt.blockNumber), kind,
                patch: kind === 'created'
                    ? {start_price: this.formatEth(args.startPrice), auction_end_time: Number(args.endTime)}
                    : {has_winner: kind === 'ended' && !this.isZeroAddress(args.winner), settlement_deadline: Number(args.settlementDeadline || 0)}
            });
        } catch (error) {
            console.warn('Auction confirmed; local refresh notice could not be saved.', error);
        }
    }

    async placeBid(id, bidAmountEth, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const core = this.coreContract;
        const auctionId = await this.resolveAuctionId(id, options);
        const bidAmount = this.parseEth(bidAmountEth);
        const deposit = await core.requiredDepositForBid(bidAmount);
        const auction = this.ordinaryIssuer || options.expectedArtworkId !== undefined ? await this.getAuctionStruct(auctionId) : null;
        await this.assertExpectedWallet(options);
        this.checkAuctionIssuer(options, auction, core, true);
        await this.recheckReviewedAuction(options, core);
        const issuer = this.ordinaryIssuer;
        const tx = await core.placeBid(auctionId, bidAmount, { value: deposit });
        console.log('Placing V4.1 deposit bid...', tx.hash);
        await this.notifyAuctionSubmitted(options, tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        if (issuer) {
            const event = await this.waitForEvent(receipt, 'BidAccepted', core);
            if (event?.args?.auctionId !== auctionId || event.args.price !== bidAmount || event.args.deposit !== deposit ||
                event.args.bidder.toLowerCase() !== options.expectedWallet.toLowerCase()) {
                throw new Error('The bid receipt did not confirm the reviewed terms.');
            }
        }
        if (options.onExtension) {
            // Only a confirmed log from this bid's Core can move the local clock.
            for (const log of receipt?.logs || []) {
                if (!log.address || log.address.toLowerCase() !== tx.to?.toLowerCase()) continue;
                try {
                    const event = core.interface.parseLog(log);
                    if (event?.name === 'AuctionExtended' && event.args.auctionId === auctionId) {
                        options.onExtension(Number(event.args.oldEndTime ?? event.args.oldEnd), Number(event.args.newEndTime ?? event.args.newEnd), Number(receipt.blockNumber));
                        break;
                    }
                } catch { /* Indexer refresh remains available for unrecognized receipts. */ }
            }
        }
        return receipt?.hash || tx.hash;
    }

    async endAuction(id, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const core = this.coreContract;
        const auctionId = await this.resolveAuctionId(id, options);
        const auction = await this.getAuctionStruct(auctionId);
        if (this.ordinaryIssuer && Number(await core.dueAuctionAction(auctionId)) !== 1) throw new Error('This auction is not ready to close.');
        await this.assertExpectedWallet(options);
        this.checkAuctionIssuer(options, auction, core, true);
        await this.recheckReviewedAuction(options, core);
        const issuer = this.ordinaryIssuer;
        const tx = issuer ? await core.closeAuction(auctionId) : await core.endAuction(auctionId);
        console.log('Ending V4.1 auction...', tx.hash);
        await this.notifyAuctionSubmitted(options, tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        if (issuer) {
            const event = await this.waitForEvent(receipt, 'AuctionClosed', core);
            if (event?.args?.auctionId !== auctionId || event.args.winner.toLowerCase() !== auction.highestBidder.toLowerCase() ||
                (event.args.deadline === 0n) !== this.isZeroAddress(auction.highestBidder)) {
                throw new Error('The receipt did not confirm the reviewed auction close.');
            }
        } else await this.publishAuctionReceipt(receipt, 'AuctionEnded', {artworkId: auction.artworkId});
        return receipt?.hash || tx.hash;
    }

    async completeSettlement(id, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const core = this.coreContract;
        const auctionId = await this.resolveAuctionId(id, options);
        const auction = await this.getAuctionStruct(auctionId);
        if (Number(auction.status) !== 2) throw new Error('This auction is not awaiting payment. Refresh the artwork to see its current state.');
        const remainingPayment = this.remainingAuctionPayment(auction);
        if ((this.ordinaryIssuer || options.expectedWallet !== undefined) &&
            String(auction.highestBidder).toLowerCase() !== String(options.expectedWallet).toLowerCase()) throw new Error('Review the winner and remaining settlement payment.');
        if ((this.ordinaryIssuer || options.expectedPaymentWei !== undefined) &&
            String(options.expectedPaymentWei) !== remainingPayment.toString()) throw new Error('Review the winner and remaining settlement payment.');
        if (this.ordinaryIssuer && Number(await core.dueAuctionAction(auctionId)) !== 0) throw new Error('This auction payment window has ended.');
        await this.assertExpectedWallet(options);
        this.checkAuctionIssuer(options, auction, core, true);
        await this.recheckReviewedAuction(options, core);
        const issuer = this.ordinaryIssuer, nft = this.nftContract;
        const tx = await core.settleAuction(auctionId, { value: remainingPayment });
        console.log('Completing V4.1 settlement...', tx.hash);
        await this.notifyAuctionSubmitted(options, tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        if (issuer) {
            const [sale, mint] = await Promise.all([this.waitForEvent(receipt, 'AuctionSettled', core),
                this.waitForEvent(receipt, 'SettledArtworkIssued', nft)]);
            if (sale?.args?.auctionId !== auctionId || sale.args.artworkId !== auction.artworkId || sale.args.price !== auction.highestBid ||
                sale.args.tokenId === 0n || mint?.args?.auctionId !== auctionId || mint.args.artworkId !== sale.args.artworkId ||
                mint.args.tokenId !== sale.args.tokenId || mint.args.firstCollector.toLowerCase() !== options.expectedWallet.toLowerCase()) {
                throw new Error('The receipt did not confirm the reviewed sale and NFT issuance.');
            }
        } else await this.publishAuctionReceipt(receipt, 'SettlementCompleted', {artworkId: auction.artworkId});
        return receipt.hash;
    }

    async claimSettlementDefault(id, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const core = this.coreContract;
        const auctionId = await this.resolveAuctionId(id, options);
        const auction = await this.getAuctionStruct(auctionId);
        if (this.ordinaryIssuer && Number(await core.dueAuctionAction(auctionId)) !== 2) throw new Error('The settlement period has not expired.');
        await this.assertExpectedWallet(options);
        this.checkAuctionIssuer(options, auction, core, true);
        const tx = this.ordinaryIssuer ? await core.finalizeDefault(auctionId) : await core.claimSettlementDefault(auctionId);
        console.log('Claiming settlement default...', tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        await this.publishAuctionReceipt(receipt, 'SettlementDefaulted', {artworkId: auction.artworkId});
        return receipt?.hash || tx.hash;
    }

    async withdraw(options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const core = this.coreContract;
        this.checkWalletIssuer(options, core, true);
        if (this.ordinaryIssuer || options.expectedCreditWei !== undefined) {
            if (!ethers.isAddress(options.expectedWallet)) throw new Error('Review the wallet receiving the credit.');
            const credit = this.ordinaryIssuer ? await core.credits(options.expectedWallet) : await core.pendingWithdrawals(options.expectedWallet);
            if (credit === 0n || String(options.expectedCreditWei) !== credit.toString()) throw new Error('Review the current withdrawable credit.');
        }
        await this.assertExpectedWallet(options);
        this.checkWalletIssuer(options, core, true);
        if (options.isCurrent && !options.isCurrent()) throw new Error('The credit review expired. Check your credit again.');
        const ordinary = Boolean(this.ordinaryIssuer);
        const tx = await core.withdraw();
        console.log('Withdrawing pending funds...', tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        if (ordinary) {
            const paid = await this.waitForEvent(receipt, 'CreditWithdrawn', core);
            if (paid?.args?.creditor?.toLowerCase() !== options.expectedWallet.toLowerCase() || !(paid.args.amount > 0n)) {
                throw Object.assign(new Error('The transaction was confirmed, but its withdrawal could not be verified. Check the receipt.'),
                    { transactionHash: receipt.hash || tx.hash });
            }
        }
        return receipt.hash || tx.hash;
    }

    async getPendingWithdrawal(address, options = {}) {
        this.ensureCore();
        const core = this.coreContract;
        this.checkWalletIssuer(options, core);
        const credit = this.ordinaryIssuer ? await core.credits(address) : await core.pendingWithdrawals(address);
        this.checkWalletIssuer(options, core);
        return this.formatEth(credit);
    }

    async donateToArtist(deployment, artworkId, creator, amountEth, message, anonymous, options = {}) {
        if (!options.expectedWallet || Number(options.expectedChainId) !== 84532 ||
            !ethers.isAddress(deployment) || this.isZeroAddress(deployment) ||
            !ethers.isAddress(creator) || this.isZeroAddress(creator) ||
            !/^[1-9]\d{0,77}$/.test(String(artworkId)) || BigInt(artworkId) >= 2n ** 256n ||
            !donationMessageState(message).valid || typeof anonymous !== 'boolean') {
            throw new Error('Review the artwork, wallet and donation details again.');
        }
        await this.ensureBaseSepoliaWrite();
        await this.assertExpectedWallet(options);
        const signer = this.signer;
        if (!signer?.getAddress || (await signer.getAddress()).toLowerCase() !== options.expectedWallet.toLowerCase()) {
            throw new Error('The wallet signer changed. Review the support again.');
        }
        const support = new ethers.Contract(deployment, [
            'function core() view returns (address)', 'function paused() view returns (bool)',
            'function donate(address creator,uint256 artworkId,string message,bool isAnonymous) payable',
            'event Donation(address indexed donor,address indexed creator,uint256 indexed artworkId,uint256 amount,string message,bool isAnonymous)'
        ], signer);
        const value = this.parseEth(amountEth);
        if (value <= 0n) throw new Error('Enter a donation greater than zero.');
        const [configuredCore, paused, artwork] = await Promise.all([
            support.core(), support.paused(), this.getArtworkStruct(artworkId)
        ]);
        if (configuredCore.toLowerCase() !== (await this.coreContract.getAddress()).toLowerCase() ||
            artwork.creator.toLowerCase() !== creator.toLowerCase()) {
            throw new Error('The donation recipient does not match this artwork.');
        }
        if (paused) throw new Error('Artist support is temporarily paused.');
        await this.assertExpectedWallet(options);
        if ((await signer.getAddress()).toLowerCase() !== options.expectedWallet.toLowerCase()) {
            throw new Error('The wallet signer changed. Review the support again.');
        }
        const tx = await support.donate(creator, artworkId, message, anonymous, {value});
        try {
            await options.onSubmitted?.(tx.hash);
        } catch (error) {
            console.warn('Support submission persistence failed:', error);
        }
        let receipt;
        try {
            receipt = await this.waitForConfirmedTransaction(tx);
        } catch (error) {
            // A broadcast with an uncertain outcome must not become a fresh
            // enabled payment form. Ethers also marks changed-calldata replacements
            // as cancelled; only an actual self-cancellation or revert is retryable.
            const cancelled = error.code === 'TRANSACTION_REPLACED' &&
                error.cancelled === true && error.reason === 'cancelled';
            if (Number(error.receipt?.status) !== 0 && !cancelled) {
                error.transactionHash = error.receipt?.hash || tx.hash;
            }
            throw error;
        }
        const confirmed = this.matchesArtistDonationReceipt(receipt, deployment, artworkId, creator,
            options.expectedWallet, {value, message, anonymous});
        if (!confirmed) {
            const error = new Error('The transaction was confirmed, but its donation event could not be verified. Check the transaction before trying again.');
            error.transactionHash = receipt.hash || tx.hash;
            throw error;
        }
        return receipt.hash || tx.hash;
    }

    matchesArtistDonationReceipt(receipt, deployment, artworkId, creator, donor, details) {
        if (Number(receipt.status) !== 1) return false;
        const events = new ethers.Interface([
            'event Donation(address indexed donor,address indexed creator,uint256 indexed artworkId,uint256 amount,string message,bool isAnonymous)'
        ]);
        return receipt.logs?.some(log => {
            if (log.address?.toLowerCase() !== deployment.toLowerCase()) return false;
            try {
                const event = events.parseLog(log);
                return event?.name === 'Donation' && event.args.donor.toLowerCase() === donor.toLowerCase() &&
                    event.args.creator.toLowerCase() === creator.toLowerCase() && event.args.artworkId === BigInt(artworkId) &&
                    (!details || (event.args.amount === details.value && event.args.message === details.message &&
                        event.args.isAnonymous === details.anonymous));
            } catch { return false; }
        });
    }

    async checkArtistDonation(deployment, artworkId, creator, hash, options = {}) {
        if (Number(options.expectedChainId) !== 84532 || !ethers.isAddress(options.expectedWallet || '') ||
            !ethers.isAddress(deployment) || this.isZeroAddress(deployment) ||
            !ethers.isAddress(creator) || this.isZeroAddress(creator) ||
            !/^[1-9]\d{0,77}$/.test(String(artworkId)) || BigInt(artworkId) >= 2n ** 256n ||
            !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Review the support transaction and wallet again.');
        await this.assertExpectedWallet(options);
        const rawProvider = await window.web3Modal?.getWalletProvider?.();
        if (!rawProvider?.request) throw new Error('Reconnect your wallet to check this transaction.');
        const provider = new ethers.BrowserProvider(rawProvider);
        if (Number((await provider.getNetwork()).chainId) !== 84532) {
            throw new Error('Switch to Base Sepolia to check this transaction.');
        }
        const receipt = await provider.getTransactionReceipt(hash);
        await this.assertExpectedWallet(options);
        if (!receipt) return {status:'unverified', hash};
        if (Number(receipt.status) === 0) return {status:'reverted', hash};
        return {status:this.matchesArtistDonationReceipt(receipt, deployment, artworkId, creator,
            options.expectedWallet) ? 'confirmed' : 'unverified', hash};
    }

    async getArtwork(artworkId) {
        this.ensureCore();
        const artwork = await this.getArtworkStruct(artworkId);
        let currentOwner = null;

        if (artwork.minted && artwork.tokenId !== 0n && this.nftContract) {
            try {
                currentOwner = await this.nftContract.ownerOf(artwork.tokenId);
            } catch {
                currentOwner = null;
            }
        }

        const status = artwork.minted ? 3 : (artwork.activeAuctionId !== 0n ? 1 : 0);
        return {
            id: artworkId.toString(),
            creator: artwork.creator,
            auctionWinner: null,
            currentOwner,
            metadataURI: artwork.metadataURI,
            minted: artwork.minted,
            canonicalFloor: this.formatEth(artwork.canonicalFloor),
            floorPrice: this.formatEth(artwork.canonicalFloor),
            salePrice: '0',
            status,
            tokenId: artwork.tokenId.toString(),
            activeAuctionId: artwork.activeAuctionId.toString(),
            createdAt: 0
        };
    }

    async getAuction(id, options = {}) {
        this.ensureCore();
        const core = this.coreContract;
        const auctionId = await this.resolveAuctionId(id, options);
        const latest = this.ordinaryIssuer ? await this.provider.getBlock('latest') : null;
        const block = latest ? { blockTag: latest.number } : {};
        const auction = await this.getAuctionStruct(auctionId, block);
        const statusName = this.auctionStatusName(auction.status);
        const uiState = {
            active: 'PRIMARY_ACTIVE',
            settlement_pending: 'WAITING_PAYMENT',
            settled: 'SOLD',
            defaulted: 'DEFAULTED',
            ended_no_bids: 'ENDED_NO_BIDS',
            runner_up_offer: 'RUNNER_UP_OFFER'
        }[statusName] || 'UNKNOWN';
        const minimumBid = Number(auction.status) === 1 && (!latest || BigInt(latest.timestamp) < auction.endTime)
            ? this.ordinaryIssuer ? await core.minimumBid(auctionId, block) : await core.minimumBid(auctionId)
            : 0n;
        const creator = this.ordinaryIssuer ? (await core.works(auction.artworkId, block)).creator : auction.creator;
        this.checkAuctionIssuer(options, auction, core);

        return {
            auctionId: auctionId.toString(),
            artworkId: auction.artworkId.toString(),
            creator,
            seller: creator,
            startTime: auction.duration == null ? null : Number(auction.originalEndTime - auction.duration),
            originalEndTime: Number(auction.originalEndTime),
            endTime: Number(auction.endTime),
            startingPrice: this.formatEth(auction.startPrice),
            startPrice: this.formatEth(auction.startPrice),
            highestBid: this.formatEth(auction.highestBid),
            currentBid: this.formatEth(auction.highestBid),
            highestBidder: auction.highestBidder,
            auctionWinner: auction.highestBidder,
            winner: auction.highestBidder,
            depositLocked: this.formatEth(auction.depositLocked),
            minimumBid: this.formatEth(minimumBid),
            requiredNextBid: this.formatEth(minimumBid),
            settlementDeadline: Number(auction.settlementDeadline),
            winnerDeadline: Number(auction.settlementDeadline),
            duration: auction.duration == null ? null : Number(auction.duration),
            totalExtension: Number(auction.totalExtension),
            status: statusName,
            state: uiState,
            ended: Number(auction.status) !== 1,
            settlementPending: Number(auction.status) === 2,
            settled: statusName === 'settled',
            defaulted: statusName === 'defaulted',
            ...(this.ordinaryIssuer && { remainingPaymentWei: statusName === 'settlement_pending' &&
                BigInt(latest.timestamp) <= auction.settlementDeadline ? this.remainingAuctionPayment(auction).toString() : null }),
            depositAmount: this.formatEth(auction.depositLocked)
        };
    }

    async getCreatorArtworks() {
        console.warn('getCreatorArtworks is indexer/Supabase-backed in V4.1');
        return [];
    }

    async relistArtwork(artworkId, newPriceEth) {
        return await this.createAuction(artworkId, newPriceEth, 24);
    }

    captureResaleRuntime() {
        const core = this.coreContract, nft = this.nftContract, signer = this.signer, provider = this.provider;
        return { core, nft, signer, assertCurrent: () => {
            if (this.coreContract !== core || this.nftContract !== nft || this.signer !== signer || this.provider !== provider) {
                throw new Error('The wallet connection changed. Review the listing again.');
            }
        } };
    }

    async getResaleManagementState(id, options = {}) {
        this.ensureCore();
        const runtime = this.captureResaleRuntime();
        const wallet = await runtime.signer.getAddress();
        await this.assertExpectedWallet({ expectedWallet: wallet, expectedChainId: 84532 });
        const tokenId = await this.resolveTokenId(id, options);
        const artworkId = await this.coreContract.tokenToArtwork(tokenId);
        const [artwork, owner, listing, coreAddress, nftAddress] = await Promise.all([
            this.getArtworkStruct(artworkId), this.nftContract.ownerOf(tokenId),
            this.coreContract.resaleListings(tokenId), runtime.core.getAddress(), runtime.nft.getAddress()
        ]);
        if (!artwork.minted || artwork.tokenId !== tokenId) throw new Error('The NFT mapping changed. Review the artwork again.');
        await this.assertExpectedWallet({ expectedWallet: wallet, expectedChainId: 84532 });
        runtime.assertCurrent();
        return { wallet, chainId: 84532, coreAddress, nftAddress, artworkId: String(artworkId), tokenId: String(tokenId), owner,
            canonicalFloor: this.formatEth(artwork.canonicalFloor),
            listing: { active: listing.active, seller: listing.seller, price: this.formatEth(listing.price) } };
    }

    async assertReviewedResale(tokenId, options, checkOwner = true) {
        const expected = options.expectedResale;
        if (!expected) return;
        const live = await this.getResaleManagementState(tokenId, { idType: 'token' });
        const sameAddress = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
        if (live.artworkId !== expected.artworkId || live.tokenId !== expected.tokenId ||
            !sameAddress(live.coreAddress, expected.coreAddress) || !sameAddress(live.nftAddress, expected.nftAddress) ||
            !sameAddress(live.wallet, expected.wallet) || live.chainId !== expected.chainId ||
            (checkOwner && (!sameAddress(live.owner, expected.owner) ||
                this.parseEth(live.canonicalFloor) !== this.parseEth(expected.canonicalFloor))) ||
            live.listing.active !== expected.listing.active ||
            (live.listing.active && (!sameAddress(live.listing.seller, expected.listing.seller) ||
                this.parseEth(live.listing.price) !== this.parseEth(expected.listing.price)))) {
            throw new Error('The listing changed since your review. Review it again before signing.');
        }
    }

    async listResale(id, priceEth, onStep, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const runtime = this.captureResaleRuntime();
        await this.assertExpectedWallet(options);
        const tokenId = await this.resolveTokenId(id, options);
        await this.assertReviewedResale(tokenId, options);
        const artworkId = await this.coreContract.tokenToArtwork(tokenId);
        const price = this.parseEth(priceEth);
        const coreAddress = await this.coreContract.getAddress();
        const seller = await this.signer.getAddress();
        const [owner, artwork] = await Promise.all([
            this.nftContract.ownerOf(tokenId), this.getArtworkStruct(artworkId)
        ]);
        if (owner.toLowerCase() !== seller.toLowerCase()) throw new Error('Only the current NFT owner can change its listing.');
        if (price <= 0n || price < artwork.canonicalFloor) throw new Error('The price is below this NFT\'s canonical floor.');
        const [approved, approvedForAll] = await Promise.all([
            this.nftContract.getApproved(tokenId),
            this.nftContract.isApprovedForAll(seller, coreAddress)
        ]);

        const needsApproval = approved.toLowerCase() !== coreAddress.toLowerCase() && !approvedForAll;
        const totalSteps = needsApproval ? 2 : 1;

        if (needsApproval) {
            onStep?.({ step: 1, totalSteps });
            await this.assertExpectedWallet(options);
            await this.assertReviewedResale(tokenId, options);
            runtime.assertCurrent();
            const approveTx = await runtime.nft.approve(coreAddress, tokenId);
            console.log('Approving Core for resale...', approveTx.hash);
            await this.waitForConfirmedTransaction(approveTx);
        }

        onStep?.({ step: totalSteps, totalSteps });
        await this.assertReviewedResale(tokenId, options);
        await this.assertExpectedWallet(options);
        runtime.assertCurrent();
        const tx = await runtime.core.listResale(tokenId, price);
        console.log('Listing resale...', tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        this.publishResaleReceipt(receipt, { artworkId, tokenId, seller, active: true, price: this.formatEth(price) });
        return receipt.hash || tx.hash;
    }

    async cancelResale(id, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const runtime = this.captureResaleRuntime();
        await this.assertExpectedWallet(options);
        const tokenId = await this.resolveTokenId(id, options);
        const [listing, seller, artworkId] = await Promise.all([
            this.coreContract.resaleListings(tokenId), this.signer.getAddress(), this.coreContract.tokenToArtwork(tokenId)
        ]);
        if (!listing.active) throw new Error('This NFT is no longer listed for sale.');
        if (listing.seller.toLowerCase() !== seller.toLowerCase()) throw new Error('Only the seller can remove this listing.');
        await this.assertReviewedResale(tokenId, options, false);
        await this.assertExpectedWallet(options);
        runtime.assertCurrent();
        const tx = await runtime.core.cancelResale(tokenId);
        const receipt = await this.waitForConfirmedTransaction(tx);
        this.publishResaleReceipt(receipt, { artworkId, tokenId, seller, active: false, price: '0' });
        return receipt.hash || tx.hash;
    }

    publishResaleReceipt(receipt, { artworkId, tokenId, seller, active, price }) {
        try {
            window.ArtSoulDB?.recordConfirmedResale?.({
                chain_id: 84532, artwork_id: String(artworkId), token_id: String(tokenId),
                transaction_hash: receipt.hash, block_number: Number(receipt.blockNumber),
                transaction_index: Number(receipt.index || 0),
                seller, active, price
            });
        } catch (error) {
            console.warn('Listing confirmed; local refresh notice could not be saved.', error);
        }
    }

    async buyResale(id, priceEth, options = {}) {
        await this.ensureBaseSepoliaWrite();
        this.ensureCore();
        const runtime = this.captureResaleRuntime();
        const buyer = await runtime.signer.getAddress();
        await this.assertExpectedWallet(options);
        const tokenId = await this.resolveTokenId(id, options);
        const [artworkId, coreAddress] = await Promise.all([
            runtime.core.tokenToArtwork(tokenId), runtime.core.getAddress()
        ]);
        const price = this.parseEth(priceEth);
        await this.assertExpectedWallet({ expectedWallet: buyer, expectedChainId: 84532 });
        runtime.assertCurrent();
        const tx = await runtime.core.buyResale(tokenId, { value: price });
        console.log('Buying resale...', tx.hash);
        const receipt = await this.waitForConfirmedTransaction(tx);
        // The receipt closes the listing while ownership and floor still come
        // from the indexer. Optional refresh work cannot undo a confirmed sale.
        try {
            for (const log of receipt.logs || []) {
                if (log.address?.toLowerCase() !== coreAddress.toLowerCase()) continue;
                let event;
                try { event = runtime.core.interface.parseLog(log); } catch { continue; }
                if (event?.name !== 'ResaleCompleted' || event.args.tokenId !== tokenId) continue;
                this.publishResaleReceipt(receipt, {
                    artworkId, tokenId, seller: event.args.seller, active: false, price: '0'
                });
                break;
            }
        } catch (error) {
            console.warn('Purchase confirmed; local refresh notice could not be saved.', error);
        }
        return receipt.hash || tx.hash;
    }

    async getAuctionBids(id, options = {}) {
        const auction = await this.getAuction(id, options);
        if (!auction.highestBidder || this.isZeroAddress(auction.highestBidder)) {
            return [];
        }
        return [{
            bidder: auction.highestBidder,
            amount: auction.highestBid,
            deposit: auction.depositLocked,
            refunded: false,
            timestamp: auction.endTime
        }];
    }

    async getResaleListing(id, options = {}) {
        this.ensureCore();
        const tokenId = await this.resolveTokenId(id, options);
        const listing = await this.coreContract.resaleListings(tokenId);
        return {
            tokenId: tokenId.toString(),
            seller: listing.seller,
            price: this.formatEth(listing.price),
            active: listing.active
        };
    }

    async isOwner() {
        this.ensureCore();
        const owner = await this.coreContract.owner();
        const currentAddress = await this.signer.getAddress();
        return owner.toLowerCase() === currentAddress.toLowerCase();
    }

    async getContractBalance() {
        this.ensureCore();
        const balance = await this.provider.getBalance(await this.coreContract.getAddress());
        return this.formatEth(balance);
    }

    async getPlatformFee() {
        this.ensureCore();
        const feeBps = await this.coreContract.PLATFORM_FEE_BPS();
        return Number(feeBps) / 100;
    }

    async withdrawFees() {
        throw new Error('V4.1 uses pull withdrawals. Treasury should call withdraw().');
    }

    async getProjectNFTState(userAddress) {
        this.ensureCore();
        const [eligibilityHash, minted] = await Promise.all([
            this.coreContract.projectEligibilityHash(userAddress),
            this.coreContract.projectNFTMinted(userAddress)
        ]);
        return {
            user: userAddress,
            eligibilityHash,
            eligible: eligibilityHash !== ethers.ZeroHash,
            minted
        };
    }

    async getAuctionConstants() {
        this.ensureCore();
        const [
            duration24,
            duration36,
            duration48,
            settlementWindow,
            depositBps,
            minDeposit,
            minAbsoluteIncrement,
            minIncrementBps,
            antiSnipingWindow,
            antiSnipingExtension,
            maxTotalExtension
        ] = await Promise.all([
            this.coreContract.AUCTION_DURATION_24H(),
            this.coreContract.AUCTION_DURATION_36H(),
            this.coreContract.AUCTION_DURATION_48H(),
            this.coreContract.SETTLEMENT_WINDOW(),
            this.coreContract.DEPOSIT_BPS(),
            this.coreContract.MIN_DEPOSIT(),
            this.coreContract.MIN_BID_INCREMENT_ABSOLUTE(),
            this.coreContract.MIN_BID_INCREMENT_BPS(),
            this.coreContract.ANTI_SNIPING_WINDOW(),
            this.coreContract.ANTI_SNIPING_EXTENSION(),
            this.coreContract.MAX_TOTAL_EXTENSION()
        ]);

        return {
            allowedDurations: [Number(duration24), Number(duration36), Number(duration48)],
            settlementWindow: Number(settlementWindow),
            depositPercentage: Number(depositBps) / 100,
            minDeposit: this.formatEth(minDeposit),
            minBidIncrementAbsolute: this.formatEth(minAbsoluteIncrement),
            minBidIncrementPercent: Number(minIncrementBps) / 100,
            antiSnipingWindow: Number(antiSnipingWindow),
            antiSnipingExtension: Number(antiSnipingExtension),
            maxTotalExtension: Number(maxTotalExtension)
        };
    }
}

window.ArtSoulContracts = new ArtSoulContracts();
window.ArtSoulTransactionErrors = Object.freeze({ message: formatTransactionError });

console.log('ArtSoul V4.1 contracts module loaded');
