import { React } from './react-runtime.js';
import { formatEther, getAddress, JsonRpcProvider } from 'ethers';
import { getCollectionNetwork } from '../config/collection-networks.js';
import { loadCollectionTemplate, selectedCollectionWallet } from '../features/collections/collection-wallet-provider.js';
import { confirmBuyerAction, readBuyerMarket, reviewBuyerAction, submitBuyerAction, verifyBuyerCollection } from '../features/collections/buyer-market.js';
import { Field } from './collection-components.jsx';

const { useEffect, useRef, useState } = React;
const enabled = import.meta.env.VITE_ARTSOUL_COLLECTION_REHEARSAL === 'true';
const explorer = 'https://sepolia.basescan.org';
const actions = { bid: 'Place funded bid', close: 'Settle opening auction', claim: 'Claim winning NFT', mint: 'Mint one NFT', withdraw: 'Withdraw available credit' };
const amount = wei => formatEther(wei) + ' test ETH';
const date = seconds => {
    const time = Number(seconds) * 1000;
    return time <= 8640000000000000 ? new Date(time).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'Open ended';
};

export default function CollectionBuyer({ issuer, creation }) {
    const [identity, setIdentity] = useState(null), [market, setMarket] = useState(null);
    const [account, setAccount] = useState(''), [bidText, setBidText] = useState('');
    const [plan, setPlan] = useState(null), [pending, setPending] = useState(null), [hashInput, setHashInput] = useState('');
    const [lastReceipt, setLastReceipt] = useState(null);
    const [message, setMessage] = useState('Checking the collection on Base Sepolia…'), [busy, setBusy] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const reader = useRef(null), running = useRef(false), mounted = useRef(false);
    const recordKey = who => 'artsoul_collection_buyer_' + identity.address + '_' + who;

    useEffect(() => {
        let cancelled = false;
        mounted.current = true;
        const provider = new JsonRpcProvider(getCollectionNetwork(84532).rpcUrls[0], 84532, { staticNetwork: true });
        const read = (method, params) => provider.send(method, params);
        reader.current = read;
        (async () => {
            try {
                const verified = await verifyBuyerCollection(issuer, creation, read, loadCollectionTemplate);
                const result = await readBuyerMarket(verified, read);
                if (cancelled) return;
                setIdentity(verified); setMarket(result); setMessage('');
                document.title = verified.name + ' | ArtSoul';
            } catch (error) {
                if (!cancelled) setMessage(error.shortMessage || error.message || 'The verified collection could not be loaded.');
            }
        })();
        return () => { cancelled = true; mounted.current = false; provider.destroy(); };
    }, [issuer, creation, attempt]);

    async function run(task) {
        if (running.current) return;
        running.current = true; setBusy(true); setMessage('');
        try { await task(); } catch (error) { setMessage(error.shortMessage || error.message || 'The request could not be completed.'); }
        finally { running.current = false; setBusy(false); }
    }

    async function connect() {
        const rpc = await selectedCollectionWallet();
        const [selected] = await rpc('eth_accounts', []);
        if (!selected) throw new Error('Choose a collector wallet.');
        const who = getAddress(selected);
        const result = await readBuyerMarket(identity, rpc, who);
        const record = JSON.parse(localStorage.getItem(recordKey(who)));
        if (who !== account) setLastReceipt(null);
        setAccount(who); setMarket(result); setPending(record); setHashInput(record?.hash || ''); setPlan(null);
    }
    async function refresh() {
        setPlan(null);
        if (account) { await connect(); return; }
        setMarket(await readBuyerMarket(identity, reader.current));
    }
    async function review(action) {
        setPlan(null);
        const rpc = await selectedCollectionWallet();
        setPlan(await reviewBuyerAction(identity, action, bidText, account, rpc));
    }
    async function submit(retry = false) {
        if (!enabled) return;
        const previous = retry ? pending?.plan : plan;
        if (!previous || !navigator.locks?.request) throw new Error('Review the action in a secure browser before submitting.');
        const key = recordKey(account);
        await navigator.locks.request(key, async () => {
            const existing = JSON.parse(localStorage.getItem(key));
            if (existing && (!retry || existing.hash || JSON.stringify(existing.plan.tx) !== JSON.stringify(previous.tx))) {
                setPending(existing); setPlan(null); setHashInput(existing.hash || ''); return;
            }
            const record = { plan: previous, hash: '' };
            const recordPending = () => { localStorage.setItem(key, JSON.stringify(record)); setPending({ ...record }); setPlan(null); };
            try {
                record.hash = await submitBuyerAction(identity, previous, await selectedCollectionWallet(), () => {
                    if (!mounted.current) throw new Error('Reopen the collection and review the action again.');
                    recordPending();
                });
            } catch (error) {
                if (!retry && (error?.code === 4001 || error?.code === 'ACTION_REJECTED')) { localStorage.removeItem(key); setPending(null); }
                throw error;
            }
            setHashInput(record.hash); recordPending();
            setMessage('Transaction submitted. Check the receipt after confirmation.');
        });
    }
    async function checkReceipt() {
        const hash = (pending.hash || hashInput).trim();
        const result = await confirmBuyerAction(identity, pending.plan, hash, reader.current);
        if (result.status === 'pending') { setMessage('Waiting for confirmation.'); return; }
        localStorage.removeItem(recordKey(account)); setPending(null); setPlan(null);
        setLastReceipt({ ...result, hash, action: pending.plan.action });
        setMarket(await readBuyerMarket(identity, reader.current, account));
    }

    const reviewButton = action => <button type="button" disabled={busy || Boolean(pending)} onClick={() => run(() => review(action))}>{actions[action]}</button>;
    return <main className="launch-page"><p><a href="/gallery">Browse artworks</a></p>
        <h1>{identity?.name || 'Collection auction'}</h1>
        {!market && <button type="button" onClick={() => setAttempt(value => value + 1)}>Check collection again</button>}
        {identity && market && <section className="launch-panel">
            <p>{identity.firstWork ? 'First artwork auction' : 'Edition auction'} on Base Sepolia</p>
            <p>{identity.firstWork
                ? 'The highest funded bid wins the first NFT. Its settled price sets the price for each remaining NFT.'
                : 'The highest funded bidders each win one edition. If all auction editions sell, winners and public mint buyers pay the lowest winning bid. Otherwise, winners pay the reserve and the public mint stays closed.'}</p>
            <dl className="launch-definition">
                <div><dt>Creator</dt><dd><bdi>{identity.creator}</bdi></dd></div>
                {market.firstCollector && <div><dt>First Collector of the Collection</dt><dd><bdi>{market.firstCollector}</bdi></dd></div>}
                <div><dt>Collection</dt><dd><a href={explorer + '/address/' + identity.address}>{identity.address}</a></dd></div>
                <div><dt>Maximum supply</dt><dd>{identity.supply.toString()}</dd></div>
                <div><dt>Opening auction</dt><dd>{market.opening.allocation.toString()} {market.opening.allocation === 1n ? 'NFT' : 'NFTs'}, reserve {amount(market.opening.price)}</dd></div>
                <div><dt>Auction status</dt><dd>{market.auction.closed ? 'Settled' : market.closing ? 'Ready to settle' :
                    market.now < market.opening.start ? 'Scheduled' : market.paused ? 'Paused' : 'Open for bids'}</dd></div>
                <div><dt>Auction window</dt><dd>{date(market.opening.start)} to {date(market.opening.end)}</dd></div>
                <div><dt>Public mint window</dt><dd>{date(market.mint.start)} to {date(market.mint.end)}</dd></div>
                <div><dt>Public mint price</dt><dd>{market.auction.closed && market.auction.subscribed ? amount(market.auction.clearingPrice) :
                    market.auction.closed ? 'Unavailable because the opening allocation did not sell out.' : 'Set by the settled opening auction if its allocation sells out.'}</dd></div>
                <div><dt>Public mint availability</dt><dd>{(market.sale.capacity - market.sale.consumed).toString()} remaining, up to {market.mint.walletLimit.toString()} per wallet</dd></div>
            </dl>
            <p><a href={explorer + '/tx/' + identity.creation}>View creation receipt</a></p>
            {market.paused && <p>New bids and public mints are paused.</p>}
            <div className="launch-actions"><button type="button" disabled={busy} onClick={() => run(refresh)}>Refresh collection</button>
                <button type="button" disabled={busy} onClick={() => run(connect)}>{account ? 'Check selected wallet' : 'Connect collector wallet'}</button></div>
            {account && market.bid && <div className="launch-stack">
                <p>Collector wallet <bdi>{account}</bdi></p>
                {market.bidding && !market.bid.sequence && !(identity.firstWork && account === identity.creator) ? <>
                    <Field label="Funded bid (test ETH)" inputMode="decimal" value={bidText} onChange={event => { setBidText(event.target.value); setPlan(null); }} />
                    <p className="launch-help">Each wallet can place one fully funded bid. Once submitted, its amount is fixed. Outbid wallets can withdraw their credit. Winners can withdraw any excess after claiming.</p>{reviewButton('bid')}
                </> : null}
                {market.bid.sequence > 0n && <p>Your bid is {amount(market.bid.amount)}. {market.bid.claimed ? 'NFT claimed.' : market.bid.winner ? 'Within the winning allocation.' : 'Outside the winning allocation.'}</p>}
                {market.closing && reviewButton('close')}
                {market.auction.closed && market.bid.winner && !market.bid.claimed && reviewButton('claim')}
                {market.minting && market.minted < market.mint.walletLimit && reviewButton('mint')}
                {market.credits > 0n && <><p>Available credit {amount(market.credits)}</p>{reviewButton('withdraw')}</>}
            </div>}
            {plan && !pending && <section className="launch-footer"><h2>Review {actions[plan.action].toLowerCase()}</h2>
                <p>To collection <bdi>{plan.tx.to}</bdi>. Wallet payment {amount(BigInt(plan.tx.value))}. Estimated execution fee {plan.gasCost} test ETH plus the Base data fee. Check the final fee in your wallet.</p>
                {(plan.action === 'mint' || plan.action === 'claim' || plan.action === 'withdraw') && <p>Recipient <bdi>{plan.tx.from}</bdi>{plan.action === 'withdraw' ? ' receives ' + amount(BigInt(plan.amount)) : ' receives one NFT'}.</p>}
                {enabled ? <button type="button" disabled={busy} onClick={() => run(() => submit())}>Review in wallet</button> : <p>Wallet submissions open on the rehearsal release.</p>}
            </section>}
            {pending && <section className="launch-footer"><h2>Check transaction</h2>
                {pending.hash ? <a href={explorer + '/tx/' + pending.hash}>View transaction</a> : <Field label="Transaction hash from wallet activity" value={hashInput} onChange={event => setHashInput(event.target.value)} />}
                <button type="button" disabled={busy} onClick={() => run(checkReceipt)}>Check receipt</button>
                {enabled && !pending.hash && <button type="button" disabled={busy} onClick={() => run(() => submit(true))}>Review the same request again</button>}
            </section>}
            {lastReceipt && <section className="launch-footer"><h2>{lastReceipt.status === 'reverted' ? 'Transaction reverted' : 'Confirmed on Base Sepolia'}</h2>
                <p>{lastReceipt.tokenId ? 'Mint confirmed for token #' + lastReceipt.tokenId + '.' :
                    lastReceipt.status === 'confirmed' ? actions[lastReceipt.action] + ' confirmed.' : 'The requested action did not complete.'}
                    {' '}<a href={explorer + '/tx/' + lastReceipt.hash}>View receipt</a></p>
                {lastReceipt.tokenId && <dl className="launch-definition">
                    <div><dt>First Collector</dt><dd><bdi>{lastReceipt.collector}</bdi></dd></div>
                    <div><dt>Owner at confirmation</dt><dd><bdi>{lastReceipt.owner}</bdi></dd></div>
                </dl>}
            </section>}
        </section>}
        <p role="status">{busy ? 'Checking collection…' : message}</p>
    </main>;
}
