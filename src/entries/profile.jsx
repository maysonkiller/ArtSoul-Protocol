import '../ui/components/artwork-audio.js';
import { ProfileEditDialog } from '../features/profile/profile-edit-dialog.jsx';
import { ProfileContentReport } from '../features/moderation/profile-content-report.jsx';
import { staffEntryHint } from '../features/admin/staff-entry.js';
import { ContextHelp } from '../ui/context-help.jsx';
import { React, createRoot, hydrateRoot } from './react-runtime.js';
import { decodeAvatar } from '../features/artwork/decoded-image.js';
import { isWalletStateSettled, resolveProfileOwnership } from '../features/profile/profile-ownership.js';
import { EmailConnection } from '../features/profile/email-connection.jsx';
import { GenesisStatus } from '../features/profile/genesis-status.jsx';
import { ProfileAuctionCredit } from '../features/profile/ordinary-credit.jsx';
import { VerificationMark } from '../ui/components/verification-mark.jsx';
import { IdentityApplication, VerifiedCollections } from '../features/profile/identity-application.jsx';
import { SavedList, useSavedEnabled } from '../features/saved/saved-list.jsx';
import { WalletNfts, useWalletNftsEnabled } from '../features/profile/wallet-nfts.jsx';
import { ProfilePageSkeleton } from './loading-skeletons.jsx';
import { inspectAuctionCreation } from '../features/auction/auction-creation.js';
import { useAuctionExpiry } from '../features/auction/use-auction-expiry.js';
import '../../supabase-client.js';
import '../../supabase-auth.js';

const { useState, useEffect, useRef } = React;

        function getProfileXLinks(profile) {
            const normalize = value => {
                const handle = String(value || '').trim()
                    .replace(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '')
                    .replace(/^@/, '').replace(/\/$/, '');
                return /^[A-Za-z0-9_]{1,15}$/.test(handle) ? handle : '';
            };
            const connected = profile?.twitter_connected === true ? normalize(profile.twitter_username) : '';
            const reported = normalize(profile?.twitter_handle);
            const links = connected ? [{ handle: connected, connected: true }] : [];
            if (reported && reported.toLowerCase() !== connected.toLowerCase()) {
                links.push({ handle: reported, connected: false });
            }
            return links;
        }

        function getProfileDiscordUrl(profile) {
            return profile?.discord_connected === true && /^https:\/\/discord\.com\/users\/\d{1,20}$/.test(profile.discord_profile_url || '')
                ? profile.discord_profile_url : '';
        }

        const GALLERY_TYPES = [
            { id: 'created', label: 'Artworks', icon: '', description: 'Works created by this artist, including works not yet minted.' },
            { id: 'auction', label: 'Auctions', icon: '', description: 'Auctions for works created by this artist.' },
            { id: 'collected', label: 'Collected', icon: '', description: 'ArtSoul NFTs currently owned by this profile.' },
            { id: 'sold', label: 'Activity', icon: '', description: 'Completed sales of works created by this artist.' },
        ];

        const WALLET_NFT_TAB = {
            id: 'wallet-nfts', label: 'Wallet NFTs', icon: '',
            description: 'NFTs and tokens held in your connected wallet across supported networks.'
        };

        function TransactionProcessingLabel() {
            return (
                <span className="inline-flex items-center justify-center gap-2">
                    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true"></span>
                    Processing...
                </span>
            );
        }

        // Returning staff can reach sign-in even after switching accounts.
        // Every protected action still requires server authorization.
        function ProfileAdminShortcut({ walletAddress }) {
            const [entry, setEntry] = useState(null);

            useEffect(() => {
                let disposed = false;
                let generation = 0;
                const validSession = () => {
                    const wallet = String(walletAddress || '').toLowerCase();
                    const liveWallet = String(
                        window.currentWalletAddress || window.artsoulSettledWalletState?.address || ''
                    ).toLowerCase();
                    const authenticatedWallet = String(window.SupabaseAuth?.getAuthenticatedWallet?.() || '').toLowerCase();
                    return /^0x[a-f0-9]{40}$/.test(wallet)
                        && wallet === liveWallet
                        && wallet === authenticatedWallet
                        && window.artsoulWalletStateSettled === true
                        && window.artsoulSettledWalletState?.isConnected === true;
                };

                const refresh = async () => {
                    const epoch = ++generation;
                    const wallet = String(walletAddress || '').toLowerCase();
                    if (!validSession()) {
                        if (!disposed) setEntry(staffEntryHint(wallet, window) ? { wallet, signIn: true } : null);
                        return;
                    }
                    try {
                        const permitted = await window.AvatarDropdown?.requestProtocolAdminAccessOnce?.();
                        if (disposed || epoch !== generation || !validSession()) return;
                        const eligible = permitted === true && window.AvatarDropdown?.protocolAdminEligible === true;
                        const checked = window.AvatarDropdown?.protocolAdminWallet === wallet &&
                            window.AvatarDropdown.protocolAdminRoleChecked === true;
                        const remembered = staffEntryHint(wallet, window, checked ? eligible : undefined);
                        setEntry(eligible || remembered ? { wallet, signIn: !eligible } : null);
                    } catch {
                        if (!disposed && epoch === generation) setEntry(null);
                    }
                };
                const dismiss = () => { generation++; if (!disposed) setEntry(null); };
                const onStorage = event => {
                    if (!event.key || event.key === 'artsoul_authenticated_wallet') dismiss();
                };
                void refresh();
                window.addEventListener('artsoul:wallet-state-settled', refresh);
                window.addEventListener('artsoul:wallet-state-changed', refresh);
                window.addEventListener('artsoul:auth-state-changed', refresh);
                window.addEventListener('pageshow', refresh);
                window.addEventListener('pagehide', dismiss);
                window.addEventListener('storage', onStorage);
                return () => {
                    disposed = true;
                    generation++;
                    window.removeEventListener('artsoul:wallet-state-settled', refresh);
                    window.removeEventListener('artsoul:wallet-state-changed', refresh);
                    window.removeEventListener('artsoul:auth-state-changed', refresh);
                    window.removeEventListener('pageshow', refresh);
                    window.removeEventListener('pagehide', dismiss);
                    window.removeEventListener('storage', onStorage);
                };
            }, [walletAddress]);

            // Fail closed synchronously on account changes, even before React
            // runs the effect cleanup for an older authorized wallet.
            const live = String(
                window.currentWalletAddress || window.artsoulSettledWalletState?.address || ''
            ).toLowerCase();
            const signedIn = String(window.SupabaseAuth?.getAuthenticatedWallet?.() || '').toLowerCase();
            const expected = String(walletAddress || '').toLowerCase();
            if (!expected || entry?.wallet !== expected || live !== expected
                || window.artsoulWalletStateSettled !== true
                || window.artsoulSettledWalletState?.isConnected !== true) return null;
            return <a href="/admin" className="profile-admin-shortcut">{signedIn === expected && !entry.signIn ? 'Admin panel' : 'Staff sign-in'}</a>;
        }

        function getProfileArtworkHref(artwork = {}) {
            const sharedHref = window.ArtSoulArtworkCard?.detailHref?.(artwork) || '';
            if (!sharedHref || sharedHref.includes('id=pending%3A')) return '';
            return sharedHref;
        }

        function ProfileArtworkCard({ artwork, onStartAuction }) {
            const SharedCard = window.ArtSoulArtworkCard?.ReactCard;
            const href = getProfileArtworkHref(artwork);
            return SharedCard ? <SharedCard artwork={artwork} minimal={true} surface="profile"
                href={href} onStartAuction={onStartAuction} /> : null;
        }

        function ProfilePage({ initialSkeletonVisible = false }) {
            const savedEnabled = useSavedEnabled();
            const walletNftsEnabled = useWalletNftsEnabled();
            const initialViewAddress = getViewAddress();
            const initialWalletHint = getStoredWalletHint();
            const hasInitialWalletHint = /^0x[a-f0-9]{40}$/i.test(initialWalletHint);
            const initiallySettled = Boolean(initialViewAddress) ||
                window.artsoulWalletStateSettled === true ||
                !hasInitialWalletHint;
            const [theme, setTheme] = useState(() => window.ThemeSync?.getTheme() || 'classic');
            const [profile, setProfile] = useState(null);
            const [profileDraft, setProfileDraft] = useState(null);
            const [profileEditLoading, setProfileEditLoading] = useState(false);
            const [profileEditError, setProfileEditError] = useState('');
            const [profileEditErrorIsNotice, setProfileEditErrorIsNotice] = useState(false);
            const [profileReportingEnabled, setProfileReportingEnabled] = useState(false);
            const [genesisProfileEnabled, setGenesisProfileEnabled] = useState(false);
            const [profileReportOpen, setProfileReportOpen] = useState(false);
            const [profileLoadError, setProfileLoadError] = useState(null);
            const [editMode, setEditMode] = useState(false);
            const [selectedGallery, setSelectedGallery] = useState('created');
            const selectedGalleryRef = useRef(selectedGallery);
            selectedGalleryRef.current = selectedGallery;
            const [myArtworks, setMyArtworks] = useState([]);
            // The tab the visible result belongs to. It lags selectedGallery until a
            // fetch commits, so the heading and the list are never out of step.
            const [displayedGallery, setDisplayedGallery] = useState('created');
            useAuctionExpiry(displayedGallery === 'auction' ? myArtworks : null);
            const visibleArtworks = displayedGallery === 'auction' ? myArtworks.filter(isLiveAuctionArtwork) : myArtworks;
            const [hasSettledArtworks, setHasSettledArtworks] = useState(false);
            const [loading, setLoading] = useState(() => Boolean(initialViewAddress || hasInitialWalletHint));
            const [artworksLoading, setArtworksLoading] = useState(() => Boolean(initialViewAddress || hasInitialWalletHint));
            const [artworksError, setArtworksError] = useState(null);
            const [isOwnProfile, setIsOwnProfile] = useState(false);
            const [walletStateSettled, setWalletStateSettled] = useState(initiallySettled);
            const [emailVerificationEnabled, setEmailVerificationEnabled] = useState(false);
            const [identityVerificationEnabled,setIdentityVerificationEnabled] = useState(false);
            const [discoveryProfile, setDiscoveryProfile] = useState(null);
            const [oauthNotice, setOAuthNotice] = useState(null);
            const fileInputRef = useRef(null);
            const profileSignalRef = useRef({ address: null, chainId: null, initialized: false });
            const profileRequestRef = useRef(0);
            const profileEditRef = useRef(0);
            const profileEditRequestRef = useRef(null);
            const profileEditWalletRef = useRef('');
            const loadedProfileAddressRef = useRef(null);
            const loadingProfileAddressRef = useRef(null);
            const artworksRequestRef = useRef(0);
            // Per-visit tab results. Presentation only; see loadMyArtworks.
            const galleryCacheRef = useRef(new Map());
            const galleryPanelRef = useRef(null);
            const transactionActionsRef = useRef(new Set());
            const [transactionActions, setTransactionActions] = useState({});
            const [addressCopied, setAddressCopied] = useState(false);
            const addressCopiedTimerRef = useRef(null);
            const [decodedProfileAvatarUrl, setDecodedProfileAvatarUrl] = useState('');
            const [profileAvatarFailed, setProfileAvatarFailed] = useState(false);
            const profileAvatarDecodeTokenRef = useRef(0);

            const isClassic = theme === 'classic';
            const connectedWalletAddress = getActiveWalletAddress();
            // Keep React-rendered theme classes aligned with ThemeManager.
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

            useEffect(() => () => {
                if (addressCopiedTimerRef.current) clearTimeout(addressCopiedTimerRef.current);
            }, []);

            useEffect(() => {
                let active = true;
                Promise.resolve(window.ArtSoulPublicConfig?.load?.())
                    .then(config => {
                        if (active) {
                            setEmailVerificationEnabled(config?.emailVerificationEnabled === true);
                            setIdentityVerificationEnabled(config?.identityVerificationEnabled === true);
                            setProfileReportingEnabled(config?.profileReportingEnabled === true);
                            setGenesisProfileEnabled(config?.genesisProfileEnabled === true);
                        }
                    })
                    .catch(() => {
                        if (active) setEmailVerificationEnabled(false);
                    });
                return () => { active = false; };
            }, []);

            useEffect(() => {
                const cancelChangedWalletEdit = () => {
                    const owner = profileEditWalletRef.current;
                    const authenticated = String(window.SupabaseAuth?.getAuthenticatedWallet?.() || '').toLowerCase();
                    if (owner && (owner !== getActiveWalletAddress().toLowerCase() ||
                        (!profileEditRequestRef.current && owner !== authenticated))) cancelProfileEdit();
                };
                window.addEventListener('artsoul:wallet-state-changed', cancelChangedWalletEdit);
                window.addEventListener('artsoul:auth-state-changed', cancelChangedWalletEdit);
                return () => {
                    window.removeEventListener('artsoul:wallet-state-changed', cancelChangedWalletEdit);
                    window.removeEventListener('artsoul:auth-state-changed', cancelChangedWalletEdit);
                    profileEditRef.current++;
                    profileEditRequestRef.current?.abort();
                };
            }, []);

            // Load profile and keep it aligned with late wallet/network state.
            useEffect(() => {
                if (new URLSearchParams(window.location.search).has('oauth_status')) {
                    handleOAuthCallback();
                }

                let disposed = false;
                const refreshProfileState = (event = null, options = {}) => {
                    if (disposed) return;

                    const viewAddress = getViewAddress();
                    // Two separate questions. An address in the URL tells us which
                    // profile to render; it proves nothing about the wallet. Deciding
                    // ownership from an unsettled wallet is what hid Edit Profile when
                    // an artwork linked to /profile?address=<own wallet>.
                    const walletSettled = isWalletStateSettled({
                        settledFlag: window.artsoulWalletStateSettled === true,
                        walletEvent: event?.detail
                    });
                    const canResolveTarget = Boolean(viewAddress) || walletSettled;
                    if (!canResolveTarget) return;
                    setWalletStateSettled(true);

                    const signal = getProfileSignal(event?.detail);
                    const previous = profileSignalRef.current;
                    const confirmedAddress = event?.detail?.isConnected
                        ? event.detail.address
                        : getActiveWalletAddress();
                    const ownership = resolveProfileOwnership({
                        walletSettled,
                        viewedAddress: viewAddress || signal.address,
                        confirmedAddress
                    });
                    // null means undecided; leave the previous value rather than
                    // committing a false that a later event might never correct.
                    if (ownership !== null) {
                        setIsOwnProfile(ownership);
                    }

                    const addressChanged = signal.address !== previous.address;
                    if (!previous.initialized || options.force || addressChanged) {
                        profileSignalRef.current = { ...signal, initialized: true };
                        loadProfile(signal.address, { walletSettled });
                    }
                };

                if (getViewAddress() || window.artsoulWalletStateSettled === true) {
                    refreshProfileState({ detail: window.artsoulSettledWalletState });
                } else if (hasInitialWalletHint) {
                    // Public profile data is safe to read while the provider
                    // restores the previous wallet. Ownership remains unknown
                    // and every protected action stays hidden until settlement.
                    const restoringAddress = initialWalletHint.toLowerCase();
                    profileSignalRef.current = {
                        address: restoringAddress,
                        chainId: null,
                        initialized: true
                    };
                    loadProfile(restoringAddress, { walletSettled: false });
                }

                window.addEventListener('artsoul:wallet-state-settled', refreshProfileState);
                window.addEventListener('artsoul:wallet-state-changed', refreshProfileState);

                return () => {
                    disposed = true;
                    window.removeEventListener('artsoul:wallet-state-settled', refreshProfileState);
                    window.removeEventListener('artsoul:wallet-state-changed', refreshProfileState);
                };
            }, []);

            React.useLayoutEffect(() => {
                if (profile && !['saved', 'wallet-nfts'].includes(selectedGallery)) {
                    loadMyArtworks();
                }
            }, [selectedGallery]);

            useEffect(() => {
                const showLinkedTab = () => {
                    if (window.location.hash === '#collected') setSelectedGallery('collected');
                    if (!isOwnProfile) return;
                    if (savedEnabled && window.location.hash === '#saved') setSelectedGallery('saved');
                    if (walletNftsEnabled && window.location.hash === '#wallet-nfts') setSelectedGallery('wallet-nfts');
                };
                showLinkedTab();
                if (!isOwnProfile && ['saved', 'wallet-nfts'].includes(selectedGallery)) setSelectedGallery('created');
                window.addEventListener('hashchange', showLinkedTab);
                return () => window.removeEventListener('hashchange', showLinkedTab);
            }, [savedEnabled, walletNftsEnabled, isOwnProfile]);

            useEffect(() => {
                if (!artworksLoading && window.scrollY === 0 && galleryPanelRef.current) {
                    galleryPanelRef.current.style.minHeight = '';
                }
            }, [artworksLoading, selectedGallery]);

            useEffect(() => {
                if (galleryPanelRef.current) galleryPanelRef.current.style.minHeight = '';
                profileEditRef.current++;
                setProfileDraft(null);
            }, [profile?.wallet_address]);

            function sleep(ms) {
                return new Promise(resolve => setTimeout(resolve, ms));
            }

            function getViewAddress() {
                const urlParams = new URLSearchParams(window.location.search);
                return urlParams.get('address') || '';
            }

            function getStoredWalletHint() {
                return window.getStoredWalletHint?.() || localStorage.getItem('artsoul_wallet') || '';
            }

            function getActiveWalletAddress() {
                return window.getCurrentWalletAddress?.() ||
                    window.currentWalletAddress ||
                    getAppKitAccountAddress() ||
                    '';
            }

            function getActiveChainId() {
                return (window.getCurrentChainId?.() ||
                    window.selectedNetworkId ||
                    window.currentChainId ||
                    getAppKitChainId() ||
                    window.ethereum?.chainId ||
                    '').toString();
            }

            function getProfileSignal(walletState = null) {
                const viewAddress = getViewAddress();
                const walletAddress = walletState?.isConnected === false
                    ? ''
                    : walletState?.address || getActiveWalletAddress();
                const chainId = walletState?.chainId || getActiveChainId();

                return {
                    address: viewAddress || walletAddress,
                    chainId: (chainId || '').toString()
                };
            }

            function getProfileDisplayName(profileData, address = '') {
                const resolver = window.ArtSoulProfileDisplay?.displayName || window.ArtSoulDB?.displayName;
                const fallbackAddress = address || profileData?.wallet_address || '';
                const fallbackName = fallbackAddress
                    ? `${fallbackAddress.slice(0, 6)}...${fallbackAddress.slice(-4)}`
                    : 'Anonymous Artist';
                return resolver?.(profileData, fallbackAddress) || fallbackName;
            }

            function getProfileAvatarUrl(profileData) {
                const resolver = window.ArtSoulProfileDisplay?.avatarUrl || window.ArtSoulDB?.avatarUrl;
                // Displayed at the uploader's own proportions; see the note in
                // avatar-dropdown.js getProfileAvatarUrl.
                return resolver?.(profileData, '') || '';
            }

            const resolvedAvatarUrl = getProfileAvatarUrl(editMode ? profileDraft || profile : profile);
            useEffect(() => {
                const token = ++profileAvatarDecodeTokenRef.current;
                setDecodedProfileAvatarUrl('');
                setProfileAvatarFailed(false);
                if (!resolvedAvatarUrl || resolvedAvatarUrl === 'uploading...') return undefined;

                const commit = url => {
                    if (token !== profileAvatarDecodeTokenRef.current) return;
                    setDecodedProfileAvatarUrl(url);
                };
                const fail = () => {
                    if (token !== profileAvatarDecodeTokenRef.current) return;
                    setProfileAvatarFailed(true);
                };
                decodeAvatar(resolvedAvatarUrl).then(commit, fail);

                return () => {
                    if (token === profileAvatarDecodeTokenRef.current) {
                        profileAvatarDecodeTokenRef.current += 1;
                    }
                };
            }, [resolvedAvatarUrl]);

            // Profiles currently display the active Base Sepolia product data.
            function getExplorerAddressUrl(address) {
                const normalized = String(address || '').trim();
                if (!/^0x[a-fA-F0-9]{40}$/.test(normalized)) return null;
                return `https://sepolia.basescan.org/address/${normalized}`;
            }

            async function handleCopyAddress(address) {
                const value = String(address || '').trim();
                if (!value) return;
                try {
                    if (navigator.clipboard?.writeText) {
                        await navigator.clipboard.writeText(value);
                    } else {
                        const helper = document.createElement('textarea');
                        helper.value = value;
                        helper.setAttribute('readonly', '');
                        helper.style.position = 'absolute';
                        helper.style.left = '-9999px';
                        document.body.appendChild(helper);
                        helper.select();
                        document.execCommand('copy');
                        helper.remove();
                    }
                    setAddressCopied(true);
                    if (addressCopiedTimerRef.current) clearTimeout(addressCopiedTimerRef.current);
                    addressCopiedTimerRef.current = setTimeout(() => setAddressCopied(false), 1500);
                } catch (error) {
                    console.warn('Copy wallet address failed:', error);
                    window.ErrorHandler?.showToast?.('Could not copy the address. Copy it manually.', 'error');
                }
            }

            function getAppKitAccountAddress() {
                try {
                    const account = window.web3Modal?.getAccount?.();
                    const accountDisconnected = account && (account.status === 'disconnected' || account.isConnected === false);
                    if (accountDisconnected) return '';
                    return account?.address || account?.allAccounts?.[0]?.address || '';
                } catch (error) {
                    return '';
                }
            }

            function getAppKitChainId() {
                try {
                    const account = window.web3Modal?.getAccount?.();
                    const state = window.web3Modal?.getState?.();
                    return account?.chainId || state?.selectedNetworkId || state?.chainId || '';
                } catch (error) {
                    return '';
                }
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

            async function waitForArtSoulDB(maxAttempts = 40, delay = 150) {
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                    if (typeof window.ArtSoulDB?.getProfile === 'function') {
                        return window.ArtSoulDB;
                    }
                    await sleep(delay);
                }
                return null;
            }

            async function waitForOAuthIntegration(maxAttempts = 40, delay = 150) {
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                    if (typeof window.OAuthIntegration?.handleCallback === 'function') {
                        return window.OAuthIntegration;
                    }
                    await sleep(delay);
                }
                return null;
            }

            function filterProfileFallbackArtworks(artworks, walletAddress, status = null) {
                const owner = (walletAddress || '').toLowerCase();
                let result = Array.isArray(artworks) ? [...artworks] : [];

                result = result.filter(artwork =>
                    artwork.is_hidden !== true &&
                    artwork.is_blocked !== true &&
                    artwork.is_deleted !== true &&
                    artwork.creator_id?.toLowerCase() === owner
                );

                if (window.ArtSoulDiscovery?.filterPublicTestnetArtworks) {
                    result = window.ArtSoulDiscovery.filterPublicTestnetArtworks(result);
                }

                if (status) {
                    result = result.filter(artwork => artwork.status === status);
                }

                return result;
            }

            function normalizeAddress(address) {
                return String(address || '').trim().toLowerCase();
            }

            function isZeroProtocolId(value) {
                const text = String(value || '').trim();
                return !text || text === '0' || text.toLowerCase() === 'none';
            }

            function hasActiveAuction(artwork = {}) {
                const status = String(artwork.status || '').toLowerCase();
                if (isMintedArtwork(artwork) || status === 'sold' || status === 'for_sale') return false;
                // A-77. The lifecycle decides, not the id. An auction that ended
                // with no bids is finished: on chain `endAuction` sets
                // Artwork.activeAuctionId back to 0, and so do settlement and a
                // winner default, so `registered` and `defaulted` are both states
                // in which the contract will accept a new auction. Reading the id
                // first said the opposite - the projection kept the finished
                // auction's id (fixed in the same change), so a released artwork
                // looked occupied and its creator was refused a new auction with
                // a message about an active auction that did not exist.
                if (status === 'registered' || status === 'defaulted') return false;
                if (status === 'auction' || status === 'awaiting_end' || status === 'settlement_pending') return true;
                // No usable lifecycle - a pending or unrecognised row. Here the
                // id is the only evidence there is, and an unknown state must
                // fail closed.
                return !isZeroProtocolId(artwork.active_auction_id || artwork.activeAuctionId);
            }

            function isMintedArtwork(artwork = {}) {
                return Boolean(artwork.minted) || !isZeroProtocolId(artwork.token_id || artwork.tokenId);
            }

            function isSoldOrSettledArtwork(artwork = {}) {
                const status = String(artwork.status || '').toLowerCase();
                return isMintedArtwork(artwork) || status === 'sold' || status === 'for_sale' || status === 'settled';
            }

            function isLiveAuctionArtwork(artwork = {}) {
                return window.ArtSoulDiscovery?.isLiveAuction?.(artwork) === true;
            }

            function isCollectedArtwork(artwork = {}, ownerAddress = '') {
                const owner = normalizeAddress(ownerAddress);
                // A creator who buys back their own mint through a completed
                // resale is still the projected current owner, so Owned must
                // not exclude creator-owned mints. Ownership comes only from
                // the indexed current_owner_address, never wallet state.
                return Boolean(owner) && isMintedArtwork(artwork) &&
                    normalizeAddress(artwork.current_owner_address) === owner;
            }

            function filterCanonicalProfileArtworks(artworks, walletAddress, galleryType = 'created') {
                const owner = normalizeAddress(walletAddress);
                let result = Array.isArray(artworks) ? [...artworks] : [];

                result = result.filter(artwork =>
                    (artwork?.source === 'v41_projection' || window.ArtSoulArtworkCard?.isRegistration?.(artwork)) &&
                    artwork.is_hidden !== true &&
                    artwork.is_blocked !== true &&
                    artwork.is_deleted !== true
                );

                if (galleryType === 'owned' || galleryType === 'collected') {
                    result = result.filter(artwork => isCollectedArtwork(artwork, owner));
                } else {
                    result = result.filter(artwork => normalizeAddress(artwork.creator_id || artwork.creator) === owner);

                    if (galleryType === 'auction') {
                        result = result.filter(isLiveAuctionArtwork);
                    } else if (galleryType === 'sold') {
                        result = result.filter(isSoldOrSettledArtwork);
                    }
                }

                return result;
            }

            // Canon rule 13 / Phase A7: write eligibility fails closed. Only
            // exact Base Sepolia 84532 evidence qualifies; an explicit chain
            // id always overrides network labels, and unknown/missing chain
            // evidence never authorizes a write. resolvePendingArtworkChainId
            // stays display-only — it defaults unknown chains to Base and
            // must never gate writes. Locally-created pending drafts store
            // chain_id 84532 and network "baseSepolia", so they stay eligible.
            function isBaseSepoliaArtwork(artwork = {}) {
                const rawChainId = artwork.chain_id ?? artwork.chainId ?? artwork.network_chain_id;
                if (rawChainId !== undefined && rawChainId !== null && String(rawChainId).trim() !== '') {
                    return Number(rawChainId) === 84532;
                }
                return String(artwork.network || '').trim() === 'baseSepolia';
            }

            function canCreateNewAuction(artwork = {}, walletAddress = '') {
                if (Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address')) return false;
                return isBaseSepoliaArtwork(artwork) &&
                    Boolean(normalizeAddress(walletAddress)) &&
                    normalizeAddress(artwork.creator_id || artwork.creator) === normalizeAddress(walletAddress) &&
                    !isMintedArtwork(artwork) &&
                    !hasActiveAuction(artwork);
            }

            function canListForResale(artwork = {}, walletAddress = '') {
                if (Object.hasOwn(artwork, 'core_address') || Object.hasOwn(artwork, 'nft_address')) return false;
                return isBaseSepoliaArtwork(artwork) &&
                    Boolean(normalizeAddress(walletAddress)) &&
                    isMintedArtwork(artwork) &&
                    normalizeAddress(artwork.current_owner_address) === normalizeAddress(walletAddress);
            }

            function sortNewestFirst(artworks = []) {
                const timestamp = window.ArtSoulArtworkCard?.toTimestamp || ((value) => new Date(value || 0).getTime() || 0);
                return [...artworks].sort((a, b) =>
                    timestamp(b.created_at || b.createdAt || b.indexed_at || b.updated_at) -
                    timestamp(a.created_at || a.createdAt || a.indexed_at || a.updated_at)
                );
            }

            function loadPendingIndexerArtworks(walletAddress, galleryType = 'created') {
                if (!walletAddress || galleryType !== 'created') {
                    return [];
                }

                try {
                    const owner = walletAddress.toLowerCase();
                    const parsed = JSON.parse(localStorage.getItem('artsoul_pending_indexer_artworks') || '[]');
                    if (!Array.isArray(parsed)) return [];

                    return parsed
                        .filter(artwork => artwork?.wallet_address?.toLowerCase() === owner || artwork?.creator_id?.toLowerCase() === owner)
                        .filter(hasConfirmedRegisterTx)
                        .map(artwork => {
                            const chainId = resolvePendingArtworkChainId(artwork);
                            const artworkId = normalizeProtocolArtworkId(artwork.artwork_id);
                            const canonicalV41Id = artwork.register_tx_hash && chainId && artworkId
                                ? `v41:${chainId}:${artworkId}`
                                : '';
                            const mediaUrl = artwork.file_url || artwork.media_url || '';
                            const missingIndexedMedia = Boolean(canonicalV41Id && !mediaUrl);
                            const auctionFailed = String(artwork.stage || '').toLowerCase() === 'auction_failed' ||
                                Boolean(artwork.auction_error_code || artwork.auction_error_message);
                            const auctionConfirmed = Boolean(artwork.auction_tx_hash);

                            return {
                                ...artwork,
                                id: canonicalV41Id || artwork.id || `pending:${artwork.temp_id}`,
                                pending_id: artwork.id || `pending:${artwork.temp_id}`,
                                canonical_v41_id: canonicalV41Id,
                                source: 'pending_indexer',
                                status: auctionFailed ? 'registered' : (canonicalV41Id ? 'indexed_missing_metadata' : 'pending_indexer'),
                                lifecycle_label: auctionFailed ? 'Artwork registered - auction failed' : (missingIndexedMedia ? 'Metadata unavailable' : 'Finalizing...'),
                                lifecycle_message: auctionFailed
                                    ? (artwork.auction_error_message || 'The artwork is registered on-chain, but auction creation failed. You can retry auction from your profile.')
                                    : missingIndexedMedia
                                    ? 'This artwork is on-chain, but its media is unavailable.'
                                    : auctionConfirmed
                                    ? 'Registration and auction are confirmed. Public display will update shortly.'
                                    : 'Submitted on-chain. Public display will update shortly.',
                                creator_id: artwork.creator_id || owner,
                                creator: artwork.creator || walletAddress,
                                title: artwork.title || 'Pending Artwork',
                                description: artwork.description || 'Submitted on-chain. Public display will update shortly.',
                                creator_value: artwork.creator_value || '0',
                                file_url: mediaUrl,
                                file_type: artwork.file_type || artwork.media_type || 'image'
                            };
                        });
                } catch {
                    return [];
                }
            }

            function hasConfirmedRegisterTx(artwork) {
                return Boolean(String(artwork?.register_tx_hash || '').trim());
            }

            function isBadPendingArtwork(artwork = {}) {
                if (hasConfirmedRegisterTx(artwork)) return false;
                const state = [
                    artwork.status,
                    artwork.stage,
                    artwork.error_code,
                    artwork.error_message
                ].join(' ').toLowerCase();
                return !hasConfirmedRegisterTx(artwork) ||
                    state.includes('fail') ||
                    state.includes('error') ||
                    state.includes('reject') ||
                    state.includes('revert') ||
                    state.includes('nonce');
            }

            window.ArtSoulCleanupBadPendingCards = function ArtSoulCleanupBadPendingCards() {
                try {
                    const key = 'artsoul_pending_indexer_artworks';
                    const current = JSON.parse(localStorage.getItem(key) || '[]');
                    const list = Array.isArray(current) ? current : [];
                    const kept = list.filter(artwork => !isBadPendingArtwork(artwork));
                    localStorage.setItem(key, JSON.stringify(kept));
                    const result = { removed: list.length - kept.length, kept: kept.length };
                    console.info('ArtSoul pending-card cleanup complete:', result);
                    return result;
                } catch (error) {
                    console.warn('ArtSoul pending-card cleanup failed:', error);
                    return { removed: 0, kept: 0, error: error.message };
                }
            };

            function normalizeProtocolArtworkId(value) {
                const text = String(value || '').trim();
                if (!text || text === '0' || text.toLowerCase() === 'none') return '';
                return /^\d+$/.test(text) ? text : '';
            }

            function resolvePendingArtworkChainId(artwork = {}) {
                const rawChainId = artwork.chain_id || artwork.chainId || artwork.network_chain_id;
                const parsed = Number(rawChainId);
                if (parsed === 84532 || parsed === 11155111) {
                    return parsed;
                }

                const network = String(artwork.network || artwork.chain || artwork.chain_name || '').toLowerCase();
                if (network.includes('base')) return 84532;
                if (network.includes('sepolia')) return 11155111;
                return 84532;
            }

            function artworkIdentityKeys(artwork = {}) {
                const keys = new Set();
                const add = (value) => {
                    const text = String(value || '').trim();
                    if (text) keys.add(text.toLowerCase());
                };

                add(artwork.register_tx_hash);
                add(artwork.transaction_hash);
                add(artwork.canonical_v41_id);
                if (String(artwork.id || '').startsWith('v41:')) {
                    add(artwork.id);
                }

                const chainId = resolvePendingArtworkChainId(artwork);
                const artworkId = normalizeProtocolArtworkId(artwork.artwork_id || artwork.blockchain_id);
                if (chainId && artworkId) {
                    add(`v41:${chainId}:${artworkId}`);
                    add(`${chainId}:${artworkId}`);
                }

                return keys;
            }

            function mergePendingIndexerArtworks(indexedArtworks, pendingArtworks) {
                const indexedKeys = new Set();
                (indexedArtworks || []).forEach(artwork => {
                    artworkIdentityKeys(artwork).forEach(key => indexedKeys.add(key));
                });

                const pending = (pendingArtworks || []).filter(artwork => {
                    return ![...artworkIdentityKeys(artwork)].some(key => indexedKeys.has(key));
                });

                return [...pending, ...(indexedArtworks || [])];
            }

            function buildDiscoveryProfile(profileData, fullArtworkCorpus) {
                if (!profileData?.wallet_address || !window.ArtSoulDiscovery) return null;
                const trust = window.ArtSoulDiscovery.computeTrustProfile(profileData, fullArtworkCorpus);
                return { trust };
            }

            async function handleOAuthCallback() {
                const oauthIntegration = await waitForOAuthIntegration();
                if (!oauthIntegration) return;

                const result = await oauthIntegration.handleCallback();
                if (result) {
                    if (!result.success) {
                        setOAuthNotice({ type: 'error', message: result.message });
                        return;
                    }
                    setOAuthNotice({
                        type: 'success',
                        message: `${result.provider === 'discord' ? 'Discord' : 'X'} account linked successfully.`
                    });
                    // OAuth can return before the wallet provider restores. A
                    // stored address is safe for a public read, never ownership.
                    await waitForArtSoulDB();
                    const walletAddress = getViewAddress() || getActiveWalletAddress() || getStoredWalletHint();
                    if (!/^0x[a-f0-9]{40}$/i.test(walletAddress)) return;
                    await loadProfile(walletAddress, { force: true });
                }
            }

            async function handleSocialConnect(provider) {
                setOAuthNotice(null);
                try {
                    const oauthIntegration = await waitForOAuthIntegration();
                    if (!oauthIntegration) throw new Error('Social linking is still loading. Please try again.');
                    // Open the wallet modal on tap when not connected, then
                    // continue linking on this same page — no error toast.
                    const walletAddress = getActiveWalletAddress() || await window.ensureWalletConnected?.() || '';
                    if (!walletAddress) return;
                    if (provider === 'discord') {
                        await oauthIntegration.connectDiscord(walletAddress);
                    } else {
                        await oauthIntegration.connectTwitter(walletAddress);
                    }
                } catch (error) {
                    setOAuthNotice({
                        type: 'error',
                        message: error?.message || 'Social account linking could not start.'
                    });
                }
            }

            async function handleSocialDisconnect(provider) {
                setOAuthNotice(null);
                try {
                    const oauthIntegration = await waitForOAuthIntegration();
                    if (!oauthIntegration) throw new Error('Social linking is still loading. Please try again.');
                    const walletAddress = getActiveWalletAddress() || await window.ensureWalletConnected?.() || '';
                    if (!walletAddress) return;
                    if (profile?.wallet_address?.toLowerCase() !== walletAddress.toLowerCase()) {
                        throw new Error('Connect the wallet for this profile before removing an account.');
                    }
                    const requestId = profileRequestRef.current;
                    const result = await oauthIntegration.disconnect(provider, walletAddress);
                    if (requestId !== profileRequestRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) return;
                    profileRequestRef.current++;
                    setProfile(result.profile || {
                        ...profile,
                        ...(provider === 'discord'
                            ? { discord_connected: false, discord_username: null }
                            : { twitter_connected: false, twitter_username: null })
                    });
                    setOAuthNotice({
                        type: 'success',
                        message: `${provider === 'discord' ? 'Discord' : 'X'} account removed.`
                    });
                    // Retire a superseded initial gallery load without clearing
                    // the confirmed identity or the current editing draft.
                    loadedProfileAddressRef.current = walletAddress.toLowerCase();
                    loadingProfileAddressRef.current = null;
                    await loadProfile(walletAddress, { force: true, gallery: selectedGalleryRef.current });
                } catch (error) {
                    setOAuthNotice({
                        type: 'error',
                        message: error?.message || 'The linked account could not be removed.'
                    });
                }
            }

            useEffect(() => {
                const refresh = () => { if (profile?.wallet_address) void loadMyArtworks(null, {fresh: true}); };
                const onVisible = () => { if (document.visibilityState === 'visible' && (window.ArtSoulDB?.confirmedAuctionUpdates?.().length || window.ArtSoulDB?.confirmedResaleUpdates?.().length)) refresh(); };
                window.addEventListener('artsoul:auction-confirmed', refresh);
                window.addEventListener('artsoul:resale-confirmed', refresh);
                document.addEventListener('visibilitychange', onVisible);
                return () => {
                    window.removeEventListener('artsoul:auction-confirmed', refresh);
                    window.removeEventListener('artsoul:resale-confirmed', refresh);
                    document.removeEventListener('visibilitychange', onVisible);
                };
            }, [profile?.wallet_address, selectedGallery]);

            async function loadProfile(walletAddressOverride = null, options = {}) {
                // Check if viewing another user's profile
                const viewAddress = getViewAddress();
                const walletAddress = viewAddress || walletAddressOverride || getActiveWalletAddress();
                const normalizedAddress = walletAddress?.toLowerCase() || null;

                if (normalizedAddress && !options.force && (
                    loadedProfileAddressRef.current === normalizedAddress ||
                    loadingProfileAddressRef.current === normalizedAddress
                )) {
                    return;
                }

                const requestId = ++profileRequestRef.current;
                setProfileLoadError(null);
                setArtworksError(null);
                // Initial loads and tab loads write the same list. They must
                // share one generation so the slower writer cannot win later.
                const artworkRequestId = ++artworksRequestRef.current;
                const previousAddress = loadingProfileAddressRef.current || loadedProfileAddressRef.current;
                const addressChanged = previousAddress !== normalizedAddress;
                const initialGallery = window.location.hash === '#collected' ? 'collected' : 'created';
                const requestedGallery = addressChanged ? initialGallery : options.gallery || selectedGallery;
                if (addressChanged) {
                    galleryCacheRef.current.clear();
                    setSelectedGallery(initialGallery);
                    setDisplayedGallery(initialGallery);
                    setHasSettledArtworks(false);
                    setMyArtworks([]);
                    setDiscoveryProfile(null);
                    setProfile(null);
                    setLoading(Boolean(walletAddress));
                }
                setArtworksLoading(true);
                if (!walletAddress) {
                    if (requestId !== profileRequestRef.current) return;
                    loadedProfileAddressRef.current = null;
                    loadingProfileAddressRef.current = null;
                    setProfile(null);
                    setMyArtworks([]);
                    setArtworksLoading(false);
                    setDiscoveryProfile(null);
                    setIsOwnProfile(false);
                    setEditMode(false);
                    setLoading(false);
                    return;
                }

                loadingProfileAddressRef.current = normalizedAddress;

                // Determine if this is the current user's profile. Undecided stays
                // undecided: committing false here is what survived until a later
                // wallet event that may never fire.
                const walletSettled = isWalletStateSettled({
                    settledFlag: options.walletSettled === true || window.artsoulWalletStateSettled === true
                });
                const isOwn = resolveProfileOwnership({
                    walletSettled,
                    viewedAddress: walletAddress,
                    confirmedAddress: getActiveWalletAddress()
                });

                try {
                    const db = await waitForArtSoulDB();
                    if (!db) {
                        throw new Error('ArtSoulDB is not ready');
                    }

                    if (options.force) db.invalidateProfileCache?.(walletAddress);
                    const profilePromise = db.getProfile(walletAddress);
                    const artworksPromise = fetchProfileArtworks(
                        { wallet_address: walletAddress },
                        requestedGallery,
                        db,
                        { limit: FIRST_GALLERY_PAGE }
                    );
                    const secondaryResults = Promise.allSettled([artworksPromise]);
                    const profileResult = await Promise.resolve(profilePromise).then(
                        value => ({ status: 'fulfilled', value }),
                        reason => ({ status: 'rejected', reason })
                    );
                    if (profileResult.status === 'rejected') throw profileResult.reason;
                    let profileData = profileResult.value;
                    if (!profileData) {
                        profileData = {
                            wallet_address: walletAddress,
                            username: '',
                            bio: '',
                            avatar_url: '',
                            twitter_handle: '',
                            discord_username: ''
                        };
                    }

                    if (requestId !== profileRequestRef.current) return;
                    // The identity request is deliberately narrow and starts in
                    // the document head. Commit it as soon as it resolves instead
                    // of holding the whole profile behind the slower artwork feed.
                    setProfile(profileData);
                    if (isOwn !== null) {
                        setIsOwnProfile(isOwn);
                    }
                    if (addressChanged || !profileResult.value) {
                        setEditMode(false);
                    }
                    setLoading(false);

                    const [artworksResult] = await secondaryResults;
                    if (requestId !== profileRequestRef.current) return;
                    const galleryAvailable = artworksResult.status === 'fulfilled';
                    const cached = galleryCacheRef.current.get(`${normalizedAddress}:${requestedGallery}`);
                    const artworkData = galleryAvailable
                        ? artworksResult.value
                        : { items: cached || [], corpus: [] };
                    if (artworkRequestId === artworksRequestRef.current) {
                        if (galleryAvailable) galleryCacheRef.current.set(`${normalizedAddress}:${requestedGallery}`, artworkData.items);
                        else setArtworksError('Artworks could not be loaded. Please retry.');
                        if (galleryAvailable && artworkData.incomplete) setArtworksError('More artworks may be available beyond this selection.');
                        setMyArtworks(artworkData.items);
                        setDisplayedGallery(requestedGallery);
                        setHasSettledArtworks(galleryAvailable || Boolean(cached));
                        setArtworksLoading(false);
                    }
                    if (galleryAvailable) setDiscoveryProfile(buildDiscoveryProfile(profileData, artworkData.corpus));
                    loadedProfileAddressRef.current = normalizedAddress;

                    // A-79: the frame is published, so the rest of the corpus can
                    // arrive behind it. A short first page cannot tell a full
                    // gallery from a short one, so anything that fills the page is
                    // read again without a bound.
                    //
                    // No loading state is set for this: the cards already on
                    // screen stay, and more appear under them. Showing a spinner
                    // over content that is already correct is the staging effect
                    // this row exists to remove.
                    if (artworkData.corpus.length >= FIRST_GALLERY_PAGE || artworkData.incomplete) {
                        try {
                            const full = await fetchProfileArtworks(
                                { wallet_address: walletAddress },
                                requestedGallery,
                                db,
                                { limit: FULL_GALLERY_LIMIT }
                            );
                            // Both guards, same as the first commit: a newer
                            // profile or a newer tab must win over a slower read
                            // that started before it.
                            if (requestId === profileRequestRef.current
                                && artworkRequestId === artworksRequestRef.current) {
                                galleryCacheRef.current.set(`${normalizedAddress}:${requestedGallery}`, full.items);
                                setMyArtworks(full.items);
                                setArtworksError(full.incomplete ? 'More artworks may be available beyond this selection.' : null);
                                setDiscoveryProfile(buildDiscoveryProfile(profileData, full.corpus));
                            }
                        } catch (error) {
                            // The bounded frame is already correct and on screen;
                            // failing to extend it is not worth replacing it.
                            if (requestId === profileRequestRef.current && artworkRequestId === artworksRequestRef.current) {
                                setArtworksError('More artworks could not be loaded. Please retry.');
                            }
                            console.warn('Could not load the rest of the gallery:', error);
                        }
                    }
                } catch (error) {
                    if (requestId !== profileRequestRef.current) return;
                    console.error('Error loading profile:', error);
                    setProfileLoadError('Your profile could not be loaded. Please retry.');
                    if (artworkRequestId === artworksRequestRef.current) setArtworksLoading(false);
                }
                if (requestId !== profileRequestRef.current) return;
                if (loadingProfileAddressRef.current === normalizedAddress) {
                    loadingProfileAddressRef.current = null;
                }
                setLoading(false);
            }

            function retryProfile() {
                const walletAddress = getViewAddress() || getActiveWalletAddress() || getStoredWalletHint();
                if (walletAddress) void loadProfile(walletAddress, { force: true });
            }

            // A-79. Two accepted repairs disagreed about the profile's first paint:
            // one committed identity as soon as the narrow profile read resolved,
            // the other published a single coherent frame. Both were right about
            // what they saw and neither could be merged as a fix for the other,
            // because one frame arrives no earlier than the slowest read and the
            // slowest read was the whole corpus - up to 200 works.
            //
            // Bounding the first read settles it instead of picking a side. The
            // opening request asks for one screenful, so the gallery lands close
            // enough behind identity that the page no longer reads as assembling
            // itself, and the rest arrives afterwards without a second loading
            // state. Nothing is hidden: the full corpus still loads, it simply
            // stops gating the first frame.
            const FIRST_GALLERY_PAGE = 24;
            const FULL_GALLERY_LIMIT = 200;

            async function fetchProfileArtworks(activeProfile, galleryType = selectedGallery, dbOverride = null, { limit = FULL_GALLERY_LIMIT } = {}) {
                if (['saved', 'wallet-nfts'].includes(galleryType)) return { items: [], corpus: [] };
                if (!activeProfile?.wallet_address) return { items: [], corpus: [] };

                const walletAddress = activeProfile.wallet_address;
                const db = dbOverride || await waitForArtSoulDB();
                if (!db?.getPublicProjectionArtworks) throw new Error('Artwork data source is not ready');
                const suppressedArtworkIds = new Set();
                const rememberSuppressedArtworks = (rows = []) => {
                    (rows.suppressed_artwork_ids || []).forEach(value => {
                        suppressedArtworkIds.add(String(value).toLowerCase());
                    });
                    return rows;
                };

                const options = galleryType === 'collected'
                    ? { owner: walletAddress, limit }
                    : { creator: walletAddress, limit, ...(galleryType === 'auction' ? { view: 'auctions' } : {}) };
                const projected = rememberSuppressedArtworks(
                    await db.getPublicProjectionArtworks(options, true)
                );
                let creatorPage = projected.creator_page;
                const seenCursors = new Set();
                const combined = [...projected];
                // A page may be empty after moderation or lifecycle filtering.
                // Scan at most eight pages and preserve the explicit incomplete state.
                for (let page = 1; page < 8 && creatorPage?.has_more && combined.length < limit; page++) {
                    const cursor = creatorPage.next_cursor;
                    if (typeof cursor !== 'string' || seenCursors.has(cursor)) throw new Error('Invalid creator page continuation');
                    seenCursors.add(cursor);
                    const more = rememberSuppressedArtworks(await db.getPublicProjectionArtworks({
                        ...options, creator_cursor: cursor, limit: limit - combined.length
                    }, true));
                    combined.push(...more);
                    creatorPage = more.creator_page;
                    if (!creatorPage) throw new Error('Creator page continuation unavailable');
                }
                const unique = projected.creator_page ? [...new Map(combined.filter(row => !suppressedArtworkIds.has(String(row.id).toLowerCase())).map(row => [row.id, row])).values()] : projected;
                const filtered = filterCanonicalProfileArtworks(unique, walletAddress, galleryType);
                const pendingIndexerArtworks = (projected.active_catalog ? [] : loadPendingIndexerArtworks(walletAddress, galleryType))
                    .filter(artwork => ![...artworkIdentityKeys(artwork)]
                        .some(key => suppressedArtworkIds.has(key)));
                const corpus = sortNewestFirst(mergePendingIndexerArtworks(filtered || [], pendingIndexerArtworks));
                return {
                    corpus,
                    items: corpus.filter(artwork => window.ArtSoulArtworkCard?.hasSafeMedia?.(artwork) === true ||
                        window.ArtSoulArtworkCard?.isRegistration?.(artwork)),
                    ...(creatorPage?.has_more ? { incomplete: true } : {})
                };
            }

            async function loadMyArtworks(profileOverride = null, { fresh = false } = {}) {
                if (['saved', 'wallet-nfts'].includes(selectedGallery)) return;
                const requestId = ++artworksRequestRef.current;
                setArtworksError(null);
                const activeProfile = profileOverride || profile;
                const requestedGallery = selectedGallery;
                // Keyed by wallet as well as tab, so one profile can never read
                // another's cached list. A transaction just changed the chain,
                // so those callers ask for a fresh read.
                const cacheKey = `${String(activeProfile?.wallet_address || '').toLowerCase()}:${requestedGallery}`;
                const cached = galleryCacheRef.current.get(cacheKey);
                if (fresh) galleryCacheRef.current.clear();
                // Keep only this tab's previous successful presentation while
                // refreshing; a failed request must not erase those cards.
                if (cached) galleryCacheRef.current.set(cacheKey, cached);

                // Switching tabs used to go to the network every time, so the
                // previous tab's cards stayed on screen for the round trip and
                // read as a flash of the wrong content. Each tab's result is
                // kept for this visit only, in memory, so coming back to one
                // already seen is instant and shows nothing but itself.
                //
                // It is a presentation cache and never a source of truth: it
                // lives in a ref, dies with the page, is dropped whenever the
                // profile changes, and the network result always replaces it.
                if (cached) {
                    setMyArtworks(cached);
                    setDisplayedGallery(requestedGallery);
                    setHasSettledArtworks(true);
                    setArtworksLoading(false);
                } else {
                    setArtworksLoading(true);
                }

                try {
                    const result = await fetchProfileArtworks(activeProfile, requestedGallery);
                    if (requestId === artworksRequestRef.current) {
                        galleryCacheRef.current.set(cacheKey, result.items);
                        // One commit: the list and the tab it belongs to.
                        setMyArtworks(result.items);
                        setDisplayedGallery(requestedGallery);
                        setArtworksError(result.incomplete ? 'More artworks may be available beyond this selection.' : null);
                        setHasSettledArtworks(true);
                        if (requestedGallery === 'created') setDiscoveryProfile(buildDiscoveryProfile(activeProfile, result.corpus));
                    }
                } catch (error) {
                    console.error('Error loading artworks:', error);
                    if (requestId === artworksRequestRef.current) {
                        setArtworksError('Artworks could not be loaded. Please retry.');
                        if (!cached) {
                            setMyArtworks([]);
                            setDisplayedGallery(requestedGallery);
                            setHasSettledArtworks(false);
                        }
                    }
                } finally {
                    if (requestId === artworksRequestRef.current) setArtworksLoading(false);
                }
            }

            useEffect(() => {
                const showEmailConfirmation = () => {
                    if (emailVerificationEnabled && isOwnProfile && walletStateSettled && connectedWalletAddress && profile &&
                        new URLSearchParams(window.location.hash.slice(1)).get('verify_email')) startProfileEdit();
                };
                showEmailConfirmation();
                window.addEventListener('hashchange', showEmailConfirmation);
                return () => window.removeEventListener('hashchange', showEmailConfirmation);
            }, [emailVerificationEnabled, isOwnProfile, walletStateSettled, connectedWalletAddress, profile?.wallet_address]);

            async function startProfileEdit() {
                const wallet = getActiveWalletAddress().toLowerCase();
                if (!profile || !isOwnProfile || !/^0x[0-9a-f]{40}$/.test(wallet) ||
                    profile.wallet_address?.toLowerCase() !== wallet || profileEditRequestRef.current) return;
                const editId = ++profileEditRef.current;
                const requestId = profileRequestRef.current;
                const controller = new AbortController();
                profileEditRequestRef.current = controller;
                profileEditWalletRef.current = wallet;
                const current = () => !controller.signal.aborted && editId === profileEditRef.current &&
                    requestId === profileRequestRef.current && getActiveWalletAddress().toLowerCase() === wallet;
                setProfileEditLoading(true);
                setProfileEditError('');
                setProfileEditErrorIsNotice(false);
                try {
                    let authFailure = null;
                    if (!await window.ensureAuthenticated?.({ onError: failure => { authFailure = failure; } })) {
                        if (current()) {
                            setProfileEditErrorIsNotice(authFailure?.code === 'AUTH_CANCELED');
                            setProfileEditError(authFailure?.message || 'Verify your wallet to edit your profile.');
                        }
                        return;
                    }
                    if (!current()) return;
                    const sessionMatches = () => String(window.SupabaseAuth?.getAuthenticatedWallet?.() || '').toLowerCase() === wallet;
                    if (!sessionMatches()) throw new Error('Your sign-in wallet changed. Please try again.');
                    const response = await fetch('/api/profile', { credentials: 'include', cache: 'no-store', signal: controller.signal,
                        headers: { 'X-ArtSoul-Wallet': wallet } });
                    const result = await response.json().catch(() => ({}));
                    if (!current() || !sessionMatches()) return;
                    if (!response.ok || !result.success) throw new Error(result.message || result.error || 'Your profile could not be opened for editing.');
                    if (result.profile && result.profile.wallet_address?.toLowerCase() !== wallet) throw new Error('The profile wallet could not be confirmed.');
                    // Private originals belong only in the editor, never in the public summary.
                    setProfileDraft(result.profile || { wallet_address: wallet, username: '', bio: '', avatar_url: '' });
                    setEditMode(true);
                } catch (error) {
                    if (current()) setProfileEditError(error.message || 'Your profile could not be opened for editing.');
                } finally {
                    if (profileEditRequestRef.current === controller) {
                        profileEditRequestRef.current = null;
                        setProfileEditLoading(false);
                    }
                }
            }

            function cancelProfileEdit() {
                profileEditRef.current++;
                profileEditRequestRef.current?.abort();
                profileEditRequestRef.current = null;
                profileEditWalletRef.current = '';
                setProfileEditLoading(false);
                setProfileDraft(null);
                setEditMode(false);
            }

            async function handleAvatarUpload(e) {
                const file = e.target.files[0];
                if (!file) return;

                // Validate file type
                if (!file.type.startsWith('image/')) {
                    alert('Please select an image file');
                    return;
                }

                // Validate file size (max 5MB)
                if (file.size > 5 * 1024 * 1024) {
                    alert('Image size must be less than 5MB');
                    return;
                }

                const draft = profileDraft || profile;
                const walletAddress = getActiveWalletAddress();
                if (!draft?.wallet_address || draft.wallet_address.toLowerCase() !== walletAddress.toLowerCase()) return;
                const editId = profileEditRef.current;
                const originalAvatar = draft.avatar_url;
                try {
                    // Ensure authenticated before upload
                    const isAuth = await window.ensureAuthenticated();
                    if (!isAuth) return;

                    if (editId !== profileEditRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) return;
                    const fileName = `avatar_${walletAddress}_${Date.now()}.${file.name.split('.').pop()}`;

                    // Show loading feedback
                    setProfileDraft(current => ({ ...draft, ...current, avatar_url: 'uploading...' }));

                    const avatarUrl = await window.ArtSoulDB.uploadFile(file, fileName);
                    if (editId !== profileEditRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) return;
                    setProfileDraft(current => ({ ...draft, ...current, avatar_url: avatarUrl }));
                } catch (error) {
                    console.error('Error uploading avatar:', error);
                    alert('Error uploading avatar: ' + error.message);
                    // Restore original avatar on error
                    if (editId === profileEditRef.current &&
                        getActiveWalletAddress().toLowerCase() === walletAddress.toLowerCase()) {
                        setProfileDraft(current => ({ ...draft, ...current, avatar_url: originalAvatar }));
                    }
                }
            }

            async function saveProfile() {
                const draft = profileDraft || profile;
                if (!profile?.wallet_address) {
                    alert('Your profile is still loading. Please wait and try again.');
                    return;
                }
                const requestId = profileRequestRef.current;
                const editId = profileEditRef.current;
                const walletAddress = getActiveWalletAddress() || await window.ensureWalletConnected?.();
                if (!walletAddress) return;
                if (profile.wallet_address.toLowerCase() !== walletAddress.toLowerCase()) {
                    alert('Connect the wallet for this profile before saving.');
                    return;
                }

                try {
                    // Authenticate before saving (only once)
                    const isAuthenticated = await window.ensureAuthenticated?.();
                    if (!isAuthenticated) {
                        return;
                    }
                    if (requestId !== profileRequestRef.current || editId !== profileEditRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) {
                        throw new Error('The wallet or profile changed during sign-in. Please try again.');
                    }
                    if (draft.avatar_url === 'uploading...') {
                        throw new Error('Wait for your avatar upload to finish before saving.');
                    }

                    const profileData = {
                        username: draft.username,
                        bio: draft.bio,
                        avatar_url: draft.avatar_url
                    };

                    let savedProfile;
                    if (profile.id) {
                        savedProfile = await window.ArtSoulDB.updateProfile(walletAddress, profileData);
                    } else {
                        savedProfile = await window.ArtSoulDB.createProfile(walletAddress, profileData);
                    }
                    if (requestId !== profileRequestRef.current || editId !== profileEditRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) return;
                    if (savedProfile?.wallet_address?.toLowerCase() !== walletAddress.toLowerCase()) {
                        throw new Error('The saved profile could not be confirmed. Reload and try again.');
                    }
                    setProfile(savedProfile);
                    setProfileDraft(null);
                    setEditMode(false);

                    // The shared header caches the profile for the page lifetime,
                    // so a saved name or avatar only reaches it through the
                    // component's own refresh entry point.
                    await window.AvatarDropdown?.refresh?.(walletAddress);
                    if (requestId !== profileRequestRef.current || editId !== profileEditRef.current ||
                        getActiveWalletAddress().toLowerCase() !== walletAddress.toLowerCase()) return;
                    alert('Profile saved!');
                } catch (error) {
                    console.error('Error saving profile:', error);
                    alert('Error saving profile: ' + error.message);
                }
            }

            function handleQuickUpload() {
                window.location.href = '/upload';
            }

            async function handleProfileConnect() {
                if (typeof window.safeConnectWallet === 'function') {
                    await window.safeConnectWallet();
                    return;
                }
                await window.web3Modal?.open?.();
            }

            function getTransactionActionKey(action, artwork) {
                const artworkKey = artwork?.id || artwork?.blockchain_id || artwork?.artwork_id || 'unknown';
                return `${action}:${artworkKey}`;
            }

            function beginTransactionAction(action, artwork) {
                const key = getTransactionActionKey(action, artwork);
                if (transactionActionsRef.current.has(key)) return null;

                transactionActionsRef.current.add(key);
                setTransactionActions(current => ({ ...current, [key]: true }));
                return key;
            }

            function finishTransactionAction(key) {
                if (!key) return;
                transactionActionsRef.current.delete(key);
                setTransactionActions(current => {
                    const next = { ...current };
                    delete next[key];
                    return next;
                });
            }

            function isTransactionActionPending(action, artwork) {
                return Boolean(transactionActions[getTransactionActionKey(action, artwork)]);
            }

            function getTransactionErrorMessage(error, fallback) {
                return window.ArtSoulTransactionErrors?.message?.(error, fallback) ||
                    error?.shortMessage ||
                    error?.reason ||
                    error?.message ||
                    fallback;
            }

            // ============================================
            // AUCTION MANAGEMENT FUNCTIONS
            // ============================================

            /**
             * Finish an artwork whose registration succeeded and whose auction
             * did not.
             *
             * Publishing is two transactions. The first is permanent the moment
             * it confirms, so a second one that fails - a wallet rejection, an
             * endpoint that stopped answering - leaves a real artwork on chain
             * with no auction and, until now, no way to give it one.
             *
             * The starting price is asked for rather than taken from the record:
             * the record has none, because the price only ever reaches the chain
             * through the auction call that failed.
             */
            async function handleStartAuction(artwork) {
                const actionKey = beginTransactionAction('create-auction', artwork);
                if (!actionKey) return;
                try {
                    let provider = await window.web3Modal?.getWalletProvider();
                    if (!provider) {
                        await window.ensureWalletConnected?.();
                        provider = await window.web3Modal?.getWalletProvider();
                    }
                    if (!provider) return;
                    await inspectAuctionCreation({
                        artworkId: artwork.blockchain_id || artwork.artwork_id,
                        chainId: isBaseSepoliaArtwork(artwork) ? 84532 : 0,
                        provider,
                        contracts: window.ArtSoulContracts
                    });
                    const href = getProfileArtworkHref(artwork);
                    if (!href) throw new Error('The artwork page is unavailable. Refresh the profile and try again.');
                    const destination = new URL(href, window.location.origin);
                    destination.searchParams.set('action', 'create-auction');
                    window.location.assign(destination.pathname + destination.search);
                } catch (error) {
                    alert(getTransactionErrorMessage(error, 'Auction setup is unavailable. Please try again.'));
                } finally {
                    finishTransactionAction(actionKey);
                }
            }

            async function handleDeleteArtwork(artwork) {
                if (!confirm(`Delete "${artwork.title}"? This cannot be undone.`)) return;

                try {
                    // Check wallet connection
                    let provider = await window.web3Modal?.getWalletProvider();
                    if (!provider) {
                        await window.ensureWalletConnected?.();
                        provider = await window.web3Modal?.getWalletProvider();
                    }
                    if (!provider) return;

                    // Verify ownership
                    const walletAddress = window.getCurrentWalletAddress?.() || await window.ensureWalletConnected?.();
                    if (!walletAddress) return;

                    if (artwork.creator_id?.toLowerCase() !== walletAddress.toLowerCase()) {
                        alert('You can only delete your own artworks');
                        return;
                    }

                    alert('Legacy artwork deletion is disabled for public testnet. On-chain/indexed artwork state remains the source of truth.');
                } catch (error) {
                    console.error('Delete failed:', error);
                    alert('Failed to delete artwork: ' + (error.message || 'Unknown error'));
                }
            }

            async function handleListForResale(artwork) {
                const actionKey = beginTransactionAction('list-resale', artwork);
                if (!actionKey) return;

                try {
                    const defaultPrice = artwork.sale_price && parseFloat(artwork.sale_price) > 0
                        ? artwork.sale_price
                        : artwork.creator_value;
                    const newPrice = prompt('Resale price (ETH):', defaultPrice || '0.01');
                    if (!newPrice) return;

                    const price = parseFloat(newPrice);
                    if (isNaN(price) || price <= 0) {
                        alert('Invalid price');
                        return;
                    }

                    // Check wallet connection
                    let provider = await window.web3Modal?.getWalletProvider();
                    if (!provider) {
                        await window.ensureWalletConnected?.();
                        provider = await window.web3Modal?.getWalletProvider();
                    }
                    if (!provider) return;

                    // Verify ownership
                    const walletAddress = window.getCurrentWalletAddress?.() || await window.ensureWalletConnected?.();
                    if (!walletAddress) return;

                    if (!canListForResale(artwork, walletAddress)) {
                        alert('Only the current owner can list this minted NFT for resale.');
                        return;
                    }

                    const tokenId = artwork.token_id || artwork.tokenId;
                    if (isZeroProtocolId(tokenId)) {
                        alert('Token ID is unavailable for resale listing.');
                        return;
                    }

                    // Initialize contracts
                    if (!window.ArtSoulContracts.marketplaceContract) {
                        await window.ArtSoulContracts.init(provider);
                    }

                    console.log('Listing NFT for resale:', tokenId);
                    await window.ArtSoulContracts.listResale(tokenId, price.toString());

                    alert('NFT listed for resale. Public state will update shortly.');
                    loadMyArtworks(null, { fresh: true }); // Reload artworks
                } catch (error) {
                    console.error('Resale listing failed:', error);
                    const message = getTransactionErrorMessage(error, 'The resale listing could not be created. Please try again.');
                    console.log('Resale listing error shown to user:', message);
                    alert(`Resale listing failed: ${message}`);
                } finally {
                    finishTransactionAction(actionKey);
                }
            }

            const viewAddress = getViewAddress();
            const editableProfile = profileDraft || profile;
            const discordProfileUrl = getProfileDiscordUrl(profile);
            const DiscordProfileLink = discordProfileUrl ? 'a' : 'span';

            if (!viewAddress && !walletStateSettled) {
                return (
                    <div
                        className="min-h-screen"
                        data-profile-static-skeleton={initialSkeletonVisible ? '' : undefined}
                    >
                        <ProfilePageSkeleton immediate={initialSkeletonVisible} />
                    </div>
                );
            }

            if (loading) {
                return (
                    <div
                        className="min-h-screen"
                        data-profile-static-skeleton={initialSkeletonVisible ? '' : undefined}
                    >
                        <ProfilePageSkeleton immediate={initialSkeletonVisible} />
                    </div>
                );
            }

            if (profileLoadError && !profile) {
                return (
                    <div className="min-h-screen profile-page">
                        <main className="site-page-container py-12">
                            <section className="profile-connect-state max-w-xl mx-auto p-8 text-center" role="alert">
                                <h1 className="text-2xl font-semibold mb-3">Profile unavailable</h1>
                                <p className="text-sm opacity-70 mb-4">{profileLoadError}</p>
                                <p className="text-sm opacity-70 mb-6">
                                    Account and artwork data cannot be verified while the data service is unavailable.
                                    This does not mean your artworks were deleted.
                                </p>
                                <div className="flex flex-wrap items-center justify-center gap-3">
                                    <button type="button" onClick={retryProfile} className="btn-main">Retry</button>
                                    <a href="/gallery" className="btn-secondary">Explore Gallery</a>
                                    <a href="/" className="btn-secondary">ArtSoul Home</a>
                                </div>
                                <p className="mt-5 text-xs opacity-70">
                                    Editing and ownership-dependent actions remain unavailable until the profile can be verified.
                                </p>
                            </section>
                        </main>
                    </div>
                );
            }

            if (!viewAddress && !connectedWalletAddress && !profile?.wallet_address) {
                return (
                    <div className="min-h-screen profile-page">
                        <main className="site-page-container py-12">
                            <section className="profile-connect-state max-w-xl mx-auto p-8 text-center">
                                <h1 className="text-2xl font-semibold mb-3">Connect your wallet to view your profile</h1>
                                <p className="text-sm opacity-70 mb-6">Your creator, auction, sales, and collected artwork sections will appear after connection.</p>
                                <button type="button" data-profile-connect="" onClick={handleProfileConnect} className="btn-main">Connect Wallet</button>
                            </section>
                        </main>
                    </div>
                );
            }

            function renderAvatar(editable) { return (<div className="profile-avatar-column flex-shrink-0">
                                    <div
                                        className={`profile-avatar-shell w-24 h-24 rounded-full overflow-hidden ${editable ? 'cursor-pointer' : ''} ${
                                            isClassic
                                                ? 'bg-gray-700 border-4 border-gray-600'
                                                : 'bg-gradient-to-br from-purple-900 to-cyan-900 border-4 border-cyan-400 neon-border'
                                        }`}
                                        style={!isClassic ? {
                                            boxShadow: '0 0 20px rgba(var(--c-accent-rgb), 0.5)',
                                            animation: 'colorShift 8s ease-in-out infinite'
                                        } : {}}
                                        onClick={() => editable && fileInputRef.current?.click()}
                                        role={editable ? "button" : undefined}
                                        tabIndex={editable ? 0 : undefined}
                                        aria-label={editable ? "Change profile photo" : undefined}
                                        onKeyDown={event => { if (editable && ["Enter", " "].includes(event.key)) { event.preventDefault(); fileInputRef.current?.click(); } }}
                                        aria-busy={Boolean(resolvedAvatarUrl && !decodedProfileAvatarUrl && !profileAvatarFailed)}
                                    >
                                        {decodedProfileAvatarUrl ? (
                                            <img src={decodedProfileAvatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                                        ) : profileAvatarFailed ? (
                                            <div className="w-full h-full flex items-center justify-center text-center text-xs opacity-70" role="status">
                                                Avatar unavailable
                                            </div>
                                        ) : resolvedAvatarUrl ? (
                                            <div className="w-full h-full" aria-hidden="true"></div>
                                        ) : (
                                            <img src="/default-avatar.png" alt="Default profile avatar" className="w-full h-full object-cover" />
                                        )}
                                    </div>
                                    {editable && (
                                        <label className="block mt-3 text-center text-sm cursor-pointer">
                                            <input
                                                type="file"
                                                accept="image/*,video/*"
                                                onChange={handleAvatarUpload}
                                                className="hidden"
                                                ref={fileInputRef}
                                            />
                                            Change photo
                                        </label>
                                    )}
                                </div>); }

            const profileAddress = profile?.wallet_address || viewAddress || connectedWalletAddress;
            const resolvedProfileName = getProfileDisplayName(profile, profileAddress);

            return (
                <div className="min-h-screen profile-page">
                    {/* Main Content */}
                    <main className="site-page-container profile-page-main py-8">
                        {/* Profile Header */}
                        <div className={`profile-hero rounded-xl p-5 mb-5 ${
                            isClassic
                                ? 'bg-gray-800/50 border border-gray-700'
                                : 'bg-gray-900/50 backdrop-blur-md border border-cyan-500/30 neon-border'
                        }`}>
                            <div className="profile-identity-layout flex items-start gap-5 flex-wrap">
                                {/* Avatar */}
                                {renderAvatar(false)}

                                {/* Profile Info */}
                                <div className="profile-identity-copy flex-1 min-w-0">
<div className="profile-display-details">
                                            <div className="profile-summary">
                                            <div className="profile-heading">
                                            <h1 className={`profile-display-name font-bold mb-1 break-words ${
                                                isClassic ? 'text-gray-100' : ''
                                            }`}>
                                                {resolvedProfileName}
                                                {profile?.profile_identity_verified === true && resolvedProfileName === profile.username &&
                                                    <VerificationMark label="Verified profile identity" />}
                                            </h1>
                                            <VerifiedCollections collections={profile?.verified_collections} />
                                            {profile?.wallet_address && (
                                                <div className="flex items-center gap-2 mb-3 flex-wrap">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCopyAddress(profile.wallet_address)}
                                                        aria-label={addressCopied ? 'Wallet address copied' : 'Copy wallet address'}
                                                        title={addressCopied ? 'Copied' : 'Click to copy address'}
                                                        className="inline-flex items-center gap-1.5 font-mono text-xs opacity-70 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0 transition-opacity"
                                                    >
                                                        <span className="break-all">
                                                            {profile.wallet_address.slice(0, 6)}...{profile.wallet_address.slice(-4)}
                                                        </span>
                                                        {addressCopied ? (
                                                            <span className="inline-flex items-center gap-1 flex-shrink-0">
                                                                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
                                                                <span className="not-italic">Copied</span>
                                                            </span>
                                                        ) : (
                                                            <svg className="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                                                        )}
                                                    </button>
                                                    {getExplorerAddressUrl(profile.wallet_address) && (
                                                        <a
                                                            href={getExplorerAddressUrl(profile.wallet_address)}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            aria-label="View wallet on BaseScan"
                                                            title="View on BaseScan"
                                                            className={`inline-flex items-center justify-center w-6 h-6 cursor-pointer opacity-70 hover:opacity-100 transition-opacity flex-shrink-0 ${
                                                                isClassic ? 'text-gray-300' : 'text-cyan-300'
                                                            }`}
                                                        >
                                                            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/></svg>
                                                        </a>
                                                    )}
                                                </div>
                                            )}
                                            </div>
                                            <p className="profile-display-bio">
                                                {profile?.bio || 'No bio yet'}
                                            </p>
                                            <div className="profile-social-action-row">
                                                <div className="profile-social-links flex gap-3 flex-wrap">
                                                    {getProfileXLinks(profile).map(link => (
                                                        <a
                                                            key={link.handle.toLowerCase()}
                                                            href={`https://x.com/${encodeURIComponent(link.handle)}`}
                                                            aria-label={`View ${link.connected ? 'verified X profile' : 'public X link'} @${link.handle}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg cursor-pointer hover:opacity-80 transition-opacity max-w-full ${
                                                            isClassic
                                                                ? 'bg-gray-700 text-gray-200 border border-gray-600'
                                                                : 'bg-cyan-900/50 text-cyan-300 border border-cyan-500/30 shadow-[0_0_15px_rgba(var(--c-accent-rgb),0.3)]'
                                                        }`}>
                                                            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
                                                            </svg>
                                                            <span className="truncate min-w-0">@{link.handle}{!link.connected && ' (public link)'}</span>
                                                        </a>
                                                    ))}
                                                    {profile?.discord_username && (
                                                        <DiscordProfileLink href={discordProfileUrl || undefined}
                                                            target={discordProfileUrl ? '_blank' : undefined}
                                                            rel={discordProfileUrl ? 'noopener noreferrer' : undefined}
                                                            aria-label={discordProfileUrl ? `View verified Discord profile ${profile.discord_username}` : undefined}
                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg max-w-full ${discordProfileUrl ? 'cursor-pointer hover:opacity-80 transition-opacity' : ''} ${
                                                            isClassic
                                                                ? 'bg-gray-700 text-gray-200 border border-gray-600'
                                                                : 'bg-purple-900/50 text-purple-300 border border-purple-500/30 shadow-[0_0_15px_rgba(var(--c-accent-2-rgb),0.3)]'
                                                        }`}>
                                                            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515a.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0a12.64 12.64 0 0 0-.617-1.25a.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057a19.9 19.9 0 0 0 5.993 3.03a.078.078 0 0 0 .084-.028a14.09 14.09 0 0 0 1.226-1.994a.076.076 0 0 0-.041-.106a13.107 13.107 0 0 1-1.872-.892a.077.077 0 0 1-.008-.128a10.2 10.2 0 0 0 .372-.292a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127a12.299 12.299 0 0 1-1.873.892a.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028a19.839 19.839 0 0 0 6.002-3.03a.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.956-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.955-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.946 2.418-2.157 2.418z"/>
                                                            </svg>
                                                            <span className="truncate min-w-0">{profile.discord_username.replace('#0', '')}{profile.discord_connected !== true && ' (self-reported)'}</span>
                                                        </DiscordProfileLink>
                                                    )}
                                                </div>
                                                {isOwnProfile && (
                                                    <div className="profile-inline-edit-action">
                                                        <button onClick={startProfileEdit} className="btn-main" disabled={profileEditLoading}>
                                                            {profileEditLoading ? 'Opening editor…' : 'Edit Profile'}
                                                        </button>
                                                        <ProfileAdminShortcut walletAddress={connectedWalletAddress} />
                                                    </div>
                                                )}
                                                {!isOwnProfile && profileReportingEnabled && profile?.id && profile?.wallet_address && (
                                                    <div className="profile-inline-edit-action"><button type="button" className="btn-secondary" onClick={() => setProfileReportOpen(true)}>Report profile</button></div>
                                                )}
                                            </div>
                                            </div>
                                            {profile?.wallet_address && (discoveryProfile || genesisProfileEnabled) && (
                                                <div className={`profile-stat-grid mt-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-sm ${
                                                    isClassic ? 'text-gray-200' : 'text-cyan-100'
                                                }`}>
                                                    <div className={`profile-stat-card p-3 rounded-lg ${
                                                        isClassic ? 'bg-gray-700/60 border border-gray-600' : 'bg-cyan-900/20 border border-cyan-500/30'
                                                    }`}>
                                                        <div className="context-help-label"><span>Trust score</span><ContextHelp topic="trust" /></div>
                                                        <div className="text-xl font-bold">{discoveryProfile?.trust.score ?? '—'}</div>
                                                        <div className="text-xs opacity-70">{discoveryProfile?.trust.tier}</div>
                                                    </div>
                                                    <div className={`profile-stat-card p-3 rounded-lg ${
                                                        isClassic ? 'bg-gray-700/60 border border-gray-600' : 'bg-purple-900/20 border border-purple-500/30'
                                                    }`}>
                                                        <div className="context-help-label"><span>Genesis</span><ContextHelp topic="genesis" /></div>
                                                        <GenesisStatus key={profile.wallet_address} wallet={profile.wallet_address} enabled={genesisProfileEnabled} />
                                                    </div>
                                                    <div className={`profile-stat-card p-3 rounded-lg ${
                                                        isClassic ? 'bg-gray-700/60 border border-gray-600' : 'bg-cyan-900/20 border border-cyan-500/30'
                                                    }`}>
                                                        <div className="context-help-label"><span>Discovery</span><ContextHelp topic="trust" /></div>
                                                        <div className="text-xl font-bold">{discoveryProfile ? `${discoveryProfile.trust.influenceWeight}x` : '—'}</div>
                                                        <div className="text-xs opacity-70">Ranking only. No price impact.</div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>



                                    {profile?.profile_content_hidden && <p className="profile-oauth-notice mt-4" role="status">Profile content is hidden pending review. Wallet identity and artwork ownership are unchanged.</p>}
                                    {profileEditError && <p className={`profile-oauth-notice mt-4${profileEditErrorIsNotice ? '' : ' is-error'}`} role={profileEditErrorIsNotice ? 'status' : 'alert'}>{profileEditError}</p>}
                                    {profileLoadError && (
                                        <div className="profile-oauth-notice is-error mt-4" role="alert">
                                            {profileLoadError}{' '}
                                            <button type="button" onClick={retryProfile}>Retry</button>
                                        </div>
                                    )}
                                    {oauthNotice && (
                                        <p
                                            className={`profile-oauth-notice mt-4 ${oauthNotice.type === 'error' ? 'is-error' : 'is-success'}`}
                                            role={oauthNotice.type === 'error' ? 'alert' : 'status'}
                                        >
                                            {oauthNotice.message}
                                        </p>
                                    )}


                                </div>
                            </div>
                        </div>

                        {profileReportOpen && profileReportingEnabled && profile?.id && profile?.wallet_address && <ProfileContentReport key={profile.wallet_address} profileWallet={profile.wallet_address} onClose={() => setProfileReportOpen(false)} />}
                        {editMode && <ProfileEditDialog onCancel={cancelProfileEdit}>
                            <div className="profile-edit-layout">
                                {renderAvatar(true)}
                                <div className="profile-edit-fields">
                                    <div data-visit-slot="profile-name" hidden />
                                    <div className="profile-identity-editor">
                                            <div className="profile-detail-field">
                                                <label htmlFor="profileName">Name</label>
                                                <input
                                                    id="profileName"
                                                    name="nickname"
                                                    type="text"
                                                    autoComplete="nickname"
                                                    value={editableProfile?.username || ''}
                                                    onChange={(e) => setProfileDraft({ ...editableProfile, username: e.target.value })}
                                                    placeholder="Your name or nickname"
                                                    className="profile-detail-input"
                                                />
                                            </div>
                                            <div className="profile-detail-field">
                                                <label htmlFor="profileBio">Bio</label>
                                                <textarea
                                                    id="profileBio"
                                                    name="bio"
                                                    value={editableProfile?.bio || ''}
                                                    onChange={(e) => setProfileDraft({ ...editableProfile, bio: e.target.value })}
                                                    placeholder="A little about you and your art"
                                                    rows={2}
                                                    className="profile-detail-input"
                                                />
                                            </div>
                                            {identityVerificationEnabled && isOwnProfile && walletStateSettled && connectedWalletAddress &&
                                                <IdentityApplication key={connectedWalletAddress.toLowerCase()} wallet={connectedWalletAddress}
                                                    profile={profile} connectedX={getProfileXLinks(profile).find(link => link.connected)?.handle} />}
                                            <section className="profile-connections" aria-labelledby="profileConnectionsTitle">
                                                <h2 id="profileConnectionsTitle">Connected accounts</h2>
                                                <p className="profile-connection-help">Connecting or disconnecting an account takes effect immediately. Save Profile and Cancel apply only to your profile details.</p>
                                                <div className="profile-connection-grid">
                                                {emailVerificationEnabled && isOwnProfile && walletStateSettled && connectedWalletAddress && (
                                                    <div className="profile-connection-provider">
                                                        <h3 className="profile-connection-label">Email</h3>
                                                        <EmailConnection key={connectedWalletAddress.toLowerCase()} walletAddress={connectedWalletAddress} />
                                                    </div>
                                                )}
                                                {/* X (Twitter) OAuth */}
                                                <div className="profile-connection-provider">
                                                    <h3 className="profile-connection-label">X</h3>
                                                    {profile?.twitter_connected === true ? (
                                                        <div className={`profile-connection-row flex items-center justify-between px-4 py-2 rounded-lg max-w-full ${
                                                            isClassic ? 'bg-gray-700 border border-gray-600' : 'bg-cyan-900/50 border border-cyan-500/30'
                                                        }`}>
                                                            <span className="profile-connection-identity flex items-center gap-2 min-w-0 flex-1">
                                                                <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
                                                                </svg>
                                                                <span className="truncate min-w-0">@{profile.twitter_username}</span>
                                                            </span>
                                                            <button
                                                                onClick={() => handleSocialDisconnect('twitter')}
                                                                type="button"
                                                                aria-label="Remove linked X account"
                                                                className="profile-connection-remove"
                                                            >
                                                                ✕
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            onClick={() => handleSocialConnect('twitter')}
                                                            type="button"
                                                            aria-label="Link X account"
                                                            className={`profile-connection-row w-full px-4 py-3 rounded-lg flex items-center justify-center ${
                                                                isClassic
                                                                    ? 'bg-gray-700 hover:bg-gray-600 text-gray-200'
                                                                    : 'bg-cyan-900/50 hover:bg-cyan-800/50 text-cyan-300 border border-cyan-500/30'
                                                            }`}
                                                        >
                                                            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
                                                            </svg>
                                                            <span>Link X</span>
                                                        </button>
                                                    )}
                                                </div>
                                                {/* Discord OAuth */}
                                                <div className="profile-connection-provider">
                                                    <h3 className="profile-connection-label">Discord</h3>
                                                    {profile?.discord_connected === true ? (
                                                        <div className={`profile-connection-row flex items-center justify-between px-4 py-2 rounded-lg max-w-full ${
                                                            isClassic ? 'bg-gray-700 border border-gray-600' : 'bg-purple-900/50 border border-purple-500/30'
                                                        }`}>
                                                            <DiscordProfileLink href={discordProfileUrl || undefined}
                                                                target={discordProfileUrl ? '_blank' : undefined}
                                                                rel={discordProfileUrl ? 'noopener noreferrer' : undefined}
                                                                aria-label={discordProfileUrl ? `View verified Discord profile ${profile.discord_username}` : undefined}
                                                                className="profile-connection-identity flex items-center gap-2 min-w-0 flex-1">
                                                                <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                    <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515a.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0a12.64 12.64 0 0 0-.617-1.25a.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057a19.9 19.9 0 0 0 5.993 3.03a.078.078 0 0 0 .084-.028a14.09 14.09 0 0 0 1.226-1.994a.076.076 0 0 0-.041-.106a13.107 13.107 0 0 1-1.872-.892a.077.077 0 0 1-.008-.128a10.2 10.2 0 0 0 .372-.292a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127a12.299 12.299 0 0 1-1.873.892a.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028a19.839 19.839 0 0 0 6.002-3.03a.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.956-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.955-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.946 2.418-2.157 2.418z"/>
                                                                </svg>
                                                                <span className="truncate min-w-0">{String(profile.discord_username || '').replace('#0', '')}</span>
                                                            </DiscordProfileLink>
                                                            <button
                                                                onClick={() => handleSocialDisconnect('discord')}
                                                                type="button"
                                                                aria-label="Remove linked Discord account"
                                                                className="profile-connection-remove"
                                                            >
                                                                ✕
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <button
                                                            onClick={() => handleSocialConnect('discord')}
                                                            type="button"
                                                            aria-label="Link Discord account"
                                                            className={`profile-connection-row w-full px-4 py-3 rounded-lg flex items-center justify-center ${
                                                                isClassic
                                                                    ? 'bg-gray-700 hover:bg-gray-600 text-gray-200'
                                                                    : 'bg-purple-900/50 hover:bg-purple-800/50 text-purple-300 border border-purple-500/30'
                                                            }`}
                                                        >
                                                            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
                                                                <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515a.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0a12.64 12.64 0 0 0-.617-1.25a.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057a19.9 19.9 0 0 0 5.993 3.03a.078.078 0 0 0 .084-.028a14.09 14.09 0 0 0 1.226-1.994a.076.076 0 0 0-.041-.106a13.107 13.107 0 0 1-1.872-.892a.077.077 0 0 1-.008-.128a10.2 10.2 0 0 0 .372-.292a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127a12.299 12.299 0 0 1-1.873.892a.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028a19.839 19.839 0 0 0 6.002-3.03a.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.956-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419c0-1.333.955-2.419 2.157-2.419c1.21 0 2.176 1.096 2.157 2.42c0 1.333-.946 2.418-2.157 2.418z"/>
                                                            </svg>
                                                            <span>Link Discord</span>
                                                        </button>
                                                    )}
                                                </div>
                                                </div>
                                            </section>
                                        </div>
                                    <div data-visit-slot="profile-save" hidden />
                                    <div className="profile-actions mt-4 flex gap-3 flex-wrap">
                                            <>
                                                <button onClick={saveProfile} className="btn-main">
                                                    Save Profile
                                                </button>
                                                <button
                                                    onClick={cancelProfileEdit}
                                                    className={`px-6 py-2 rounded-lg font-medium ${
                                                        isClassic ? 'bg-gray-700 text-gray-300' : 'bg-gray-700 text-gray-300'
                                                    }`}
                                                >
                                                    Cancel
                                                </button>
                                            </>
                                        </div>
                                </div>
                            </div>
                        </ProfileEditDialog>}

                        {/* Profile customization is paused by the founder. Stored layouts and the editor remain available for a future release. */}

                        <section ref={galleryPanelRef} className="profile-collection-panel" aria-label="Profile artworks">
                        {/* Gallery Tabs */}
                        <nav className="profile-sections-nav" aria-label="Profile content">
                            <div className="profile-section-tabs flex flex-wrap gap-3" data-wallet-nfts={walletNftsEnabled && isOwnProfile}>
                                {[...GALLERY_TYPES, ...(walletNftsEnabled && isOwnProfile ? [WALLET_NFT_TAB] : []), ...(savedEnabled && isOwnProfile ? [{ id: 'saved', label: 'Favorites', icon: '' }] : [])].map(gallery => (
                                    <button
                                        key={gallery.id}
                                        type="button"
                                        aria-pressed={selectedGallery === gallery.id}
                                        onClick={() => {
                                            if (gallery.id !== selectedGallery) {
                                                // Retire the outgoing read before the next effect
                                                // starts its load, so it cannot settle this tab.
                                                artworksRequestRef.current++;
                                                setArtworksError(null);
                                                // Keep the tabs under the pointer when a long list
                                                // is replaced by an empty list or sign-in prompt.
                                                const panel = galleryPanelRef.current;
                                                if (panel) panel.style.minHeight = `max(0px, calc(100dvh - ${panel.getBoundingClientRect().top}px))`;
                                                const publicGallery = !['saved', 'wallet-nfts'].includes(gallery.id);
                                                const cached = publicGallery && galleryCacheRef.current.get(`${profile.wallet_address.toLowerCase()}:${gallery.id}`);
                                                if (cached) {
                                                    setMyArtworks(cached);
                                                    setDisplayedGallery(gallery.id);
                                                    setHasSettledArtworks(true);
                                                }
                                                setArtworksLoading(publicGallery && !cached);
                                                setSelectedGallery(gallery.id);
                                                const linkedTabs = ['saved', 'wallet-nfts', 'collected'];
                                                if (linkedTabs.includes(gallery.id) || linkedTabs.includes(window.location.hash.slice(1))) {
                                                    const hash = linkedTabs.includes(gallery.id) ? '#' + gallery.id : '';
                                                    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + hash);
                                                }
                                            }
                                        }}
                                        className="profile-content-tab"
                                    >
                                        {gallery.icon} {gallery.label}
                                    </button>
                                ))}
                            </div>
                        </nav>

                        {/* Gallery Content */}
                        {selectedGallery === 'sold' && isOwnProfile && walletStateSettled && connectedWalletAddress &&
                            connectedWalletAddress.toLowerCase() === profile?.wallet_address?.toLowerCase() &&
                            <ProfileAuctionCredit key={connectedWalletAddress.toLowerCase()} wallet={connectedWalletAddress} />}
                        {selectedGallery === 'wallet-nfts' ? (isOwnProfile && walletNftsEnabled && <WalletNfts key={profile.wallet_address} wallet={profile.wallet_address} />) : selectedGallery === 'saved' ? (isOwnProfile && savedEnabled && <SavedList key={profile.wallet_address} wallet={profile.wallet_address} />) : (
                        <div className="profile-gallery-panel p-6">
                            <div className="flex items-center justify-between mb-6">
                                <div className="profile-gallery-heading">
                                    <h3 className={`text-xl font-bold ${
                                        isClassic ? 'text-gray-100' : 'text-cyan-300'
                                    }`}>
                                        {GALLERY_TYPES.find(g => g.id === selectedGallery)?.label}
                                    </h3>
                                    {selectedGallery === 'sold' && <h4 className="profile-activity-kind">Sales</h4>}
                                    <p className="profile-gallery-description">{GALLERY_TYPES.find(g => g.id === selectedGallery)?.description}</p>
                                </div>
                                {artworksLoading ? (
                                    <span
                                        className={`profile-gallery-loading-note text-sm ${
                                            isClassic ? 'text-gray-400' : 'text-purple-300'
                                        }`}
                                        role="status"
                                    >
                                        Loading{'…'}
                                    </span>
                                ) : !artworksError && (
                                    <span className={`text-sm ${
                                        isClassic ? 'text-gray-400' : 'text-purple-300'
                                    }`}>
                                        {visibleArtworks.length} items
                                    </span>
                                )}
                            </div>

                            {artworksError && (
                                <div className="profile-oauth-notice is-error mb-4" role="alert">
                                    {artworksError}{' '}
                                    <button type="button" className="btn-secondary" disabled={artworksLoading} onClick={() => void loadMyArtworks()}>Retry artworks</button>
                                </div>
                            )}
                            <div className="profile-artwork-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3" aria-busy={artworksLoading}>
                                {displayedGallery !== selectedGallery || (artworksLoading && !hasSettledArtworks) ? null : (
                                    <>
                                        {/* Add New is a Created Artworks action only. */}
                                        {isOwnProfile && selectedGallery === 'created' && (
                                            <button
                                                type="button"
                                                onClick={handleQuickUpload}
                                                className="artsoul-artwork-card artsoul-add-new-card text-center self-stretch"
                                                style={{ borderStyle: 'dashed', cursor: 'pointer' }}
                                                aria-label="Publish a new artwork"
                                            >
                                                <div className="artsoul-card-media">
                                                    <div className="text-center" style={{ color: 'var(--c-accent)' }}>
                                                        <div className="text-5xl leading-none mb-3" aria-hidden="true">+</div>
                                                        <div className="text-sm font-semibold">Add New</div>
                                                    </div>
                                                </div>
                                                <div className="artsoul-card-body">
                                                    <h4 className="artsoul-card-title">Publish Artwork</h4>
                                                </div>
                                            </button>
                                        )}

                                        {visibleArtworks.map(artwork => (
                                            <ProfileArtworkCard key={artwork.id} artwork={artwork}
                                                onStartAuction={() => handleStartAuction(artwork)} />
                                        ))}

                                        {!artworksError && visibleArtworks.length === 0 && (
                                            <div className="profile-empty-state col-span-full p-6 text-center text-sm opacity-70">
                                                {selectedGallery === 'created' && 'No created artworks yet.'}
                                                {selectedGallery === 'auction' && 'No auctions to show.'}
                                                {selectedGallery === 'sold' && 'No completed sales yet.'}
                                                {selectedGallery === 'collected' && 'No collected NFTs yet.'}
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        </div>
                        )}
                        </section>
                    </main>
                </div>
            );
        }

        const profileAppRoot = document.getElementById('app');
        if (profileAppRoot) {
            const initialSkeletonVisible = Boolean(
                profileAppRoot.querySelector('[data-profile-static-skeleton]')
            );
            const profilePage = <ProfilePage initialSkeletonVisible={initialSkeletonVisible} />;
            if (initialSkeletonVisible) {
                // The HTML already painted the exact loading tree. Adopt it in
                // place so no empty application root appears while the module
                // graph and public profile request settle.
                const walker = document.createTreeWalker(profileAppRoot, NodeFilter.SHOW_TEXT);
                const whitespaceNodes = [];
                while (walker.nextNode()) {
                    if (!walker.currentNode.nodeValue?.trim()) whitespaceNodes.push(walker.currentNode);
                }
                whitespaceNodes.forEach(node => node.remove());
                hydrateRoot(profileAppRoot, profilePage);
            } else {
                createRoot(profileAppRoot).render(profilePage);
            }
            profileAppRoot.dataset.profileEntryMounted = 'true';
            window.dispatchEvent(new CustomEvent('artsoul:profile-entry-mounted'));
        }

        // Theme is managed by ThemeManager
