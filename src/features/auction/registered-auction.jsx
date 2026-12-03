import { React } from '../../entries/react-runtime.js';
import { formatAuctionOpeningTerms } from './auction-creation.js';
import { inspectRegisteredAuction, isSelectedRegistration, reviewRegisteredTerms, submitRegisteredAuction } from './registered-auction.js';

export function RegisteredAuction({work, routeId, routeIssuer, wallet}) {
    const [state, setState] = React.useState({});
    const [price, setPrice] = React.useState('');
    const [hours, setHours] = React.useState(24);
    const busy = React.useRef(false);
    const sequence = React.useRef(0);
    React.useEffect(() => {
        const invalidate = event => {
            const selected = event.detail;
            if (selected?.isConnected && selected.address?.toLowerCase() === wallet.toLowerCase() && Number(selected.chainId) === 84532) return;
            sequence.current++;
            busy.current = false;
            setState({});
        };
        window.addEventListener('artsoul:wallet-state-changed', invalidate);
        return () => { sequence.current++; window.removeEventListener('artsoul:wallet-state-changed', invalidate); };
    }, [wallet]);
    const contracts = window.ArtSoulContracts;
    try { if (!isSelectedRegistration(contracts, work, routeId, routeIssuer)) return null; }
    catch { return null; }

    async function perform(step) {
        if (busy.current) return;
        busy.current = true;
        const turn = ++sequence.current;
        const isCurrent = () => turn === sequence.current;
        let submitted;
        setState(current => ({...current, busy: true, error: ''}));
        try {
            const provider = await window.web3Modal?.getWalletProvider?.();
            const context = {contracts, provider, work, wallet, routeId, routeIssuer};
            if (step === 'check') {
                const quote = await inspectRegisteredAuction(context);
                if (isCurrent()) {
                    setPrice(quote.state.minimum || '');
                    setState({quote});
                }
            } else if (step === 'review') {
                const terms = await reviewRegisteredTerms(contracts, state.quote, price, hours);
                if (isCurrent()) setState({quote: state.quote, terms});
            } else {
                const tx = await submitRegisteredAuction(context, state.quote, state.terms, isCurrent, hash => {
                    submitted = hash;
                    if (isCurrent()) setState({busy: true, hash});
                });
                if (isCurrent()) setState({hash: tx, confirmed: true, action: state.quote.state.action});
            }
        } catch (error) {
            const rejected = error.code === 4001 || error.code === 'ACTION_REJECTED';
            const message = submitted ? 'Check the transaction in the explorer before trying again.' :
                rejected ? 'Wallet request cancelled.' : error.shortMessage || error.message || 'The auction is temporarily unavailable.';
            if (isCurrent()) setState({error: message, hash: submitted, ...(step === 'review' && {quote: state.quote})});
        } finally { if (isCurrent()) busy.current = false; }
    }
    const quote = state.quote;
    const opening = quote?.state.action === 'open';
    const bidding = quote?.state.action === 'bid';
    const closing = quote?.state.action === 'close';
    const settling = quote?.state.action === 'settle';
    const confirmedLabels = {open: 'Auction opened.', bid: 'Bid confirmed.', close: 'Auction closed.', settle: 'Payment confirmed and NFT minted.'};
    const edit = () => setState({quote});
    return <section className="artwork-page-panel p-5 space-y-3" aria-labelledby="registered-auction-title">
        <h3 id="registered-auction-title">Base Sepolia auction</h3>
        {!quote && !state.hash && <p>Check this registration and current auction terms with your connected wallet.</p>}
        {quote && <fieldset disabled={state.busy} className="space-y-3">
            <legend>{opening ? 'Open an auction for this work' : (bidding ? 'Bid in auction #' : closing ? 'Close auction #' : 'Pay for auction #') + quote.state.auctionId}</legend>
            {bidding && <p>Minimum bid: {quote.state.minimum} test ETH. Bidding closes <time dateTime={new Date(quote.state.end * 1000).toISOString()}>{new Date(quote.state.end * 1000).toUTCString()}</time>.</p>}
            {(opening || bidding) && <label>{opening ? 'Starting price' : 'Your bid'} (test ETH)
                <input className="input-field" inputMode="decimal" value={price} onChange={event => {setPrice(event.target.value); edit();}} /></label>}
            {closing && <p>{/^0x0{40}$/.test(quote.state.highestBidder) ? 'Bidding ended without bids. Closing releases the work for a new auction.' :
                'Bidding ended. Closing opens the payment window for the highest bidder.'} Your wallet pays only test gas.</p>}
            {settling && <p>Winning price: {contracts.formatEth(quote.state.highest)} test ETH. Deposit held: {quote.state.locked} test ETH.
                Amount due now: <strong>{quote.state.payment} test ETH</strong> plus network gas. Pay by {new Date(quote.state.deadline * 1000).toUTCString()} to mint the NFT to your wallet.</p>}
            {opening && <label>Duration <select value={hours} onChange={event => {setHours(Number(event.target.value)); edit();}}>
                {[24, 36, 48].map(value => <option key={value} value={value}>{value} hours</option>)}</select></label>}
            {state.terms ? <>{(opening || bidding) && <p>{opening ? formatAuctionOpeningTerms(state.terms.price, state.terms.hours) :
                'Bid: ' + state.terms.price + ' test ETH. Deposit due now: ' + state.terms.deposit + ' test ETH plus network gas.'}</p>}
                <button type="button" className="btn-main" onClick={() => perform('send')}>Review in wallet</button></> :
                <button type="button" className="btn-secondary" onClick={() => perform('review')}>Review terms</button>}
        </fieldset>}
        {state.error && <p role="alert">{state.error}</p>}
        {state.hash && <p role="status">{state.confirmed ? confirmedLabels[state.action] + ' ' : 'Transaction submitted. '}
            <a href={'https://sepolia.basescan.org/tx/' + state.hash} target="_blank" rel="noopener noreferrer">View transaction</a></p>}
        {!quote && (!state.hash || state.confirmed) && <button type="button" className="btn-secondary" disabled={state.busy}
            onClick={() => perform('check')}>{state.busy ? 'Checking auction…' : 'Check auction'}</button>}
    </section>;
}
