import { React } from '../../entries/react-runtime.js';
import { readProfileCredit, withdrawProfileCredit } from './ordinary-credit.js';

function pendingArchive(wallet) {
    try {
        const pending = JSON.parse(window.sessionStorage.getItem('artsoul_profile_early_withdrawal_84532_' + wallet.toLowerCase()));
        if (/^0x[0-9a-f]{64}$/.test(pending?.hash) && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(pending.nonce)) return pending;
    } catch {}
}

function rememberArchive(wallet, pending) {
    try {
        const key = 'artsoul_profile_early_withdrawal_84532_' + wallet.toLowerCase();
        if (pending) window.sessionStorage.setItem(key, JSON.stringify(pending));
        else window.sessionStorage.removeItem(key);
    } catch {}
}

export function OrdinaryCredit({ wallet, archived = false }) {
    const [state, setState] = React.useState(() => archived ? { submitted: pendingArchive(wallet) } : {});
    const sequence = React.useRef(0);
    const busy = React.useRef(false);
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
    if (!archived) {
        try { if (!contracts?.getConfiguredOrdinaryIssuer?.()) return null; } catch { return null; }
    }

    async function act(action) {
        if (busy.current) return;
        const request = ++sequence.current;
        const isCurrent = () => sequence.current === request;
        busy.current = true;
        setState({ pending: true, quote: state.quote, submitted: state.submitted });
        try {
            const provider = await window.web3Modal?.getWalletProvider?.();
            if (!isCurrent()) return;
            if (archived) {
                const archive = await import('./archived-credit.js');
                if (!isCurrent()) return;
                let submitted = state.submitted || pendingArchive(wallet);
                if (!submitted && action !== 'withdraw') {
                    const quote = await archive.readArchivedCredit(provider, wallet);
                    if (isCurrent()) setState({ quote });
                    return;
                }
                if (!submitted) {
                    submitted = await archive.requestArchivedWithdrawal(provider, wallet, state.quote, isCurrent);
                    rememberArchive(wallet, submitted);
                }
                if (isCurrent()) setState({ pending: true, submitted });
                try {
                    const status = await archive.archivedWithdrawalStatus(provider, wallet, submitted);
                    if (status !== 'pending') rememberArchive(wallet, null);
                    if (isCurrent()) setState(status === 'pending' ? { submitted } : { hash: submitted.hash, status });
                } catch {
                    if (isCurrent()) setState({ submitted, error: 'The receipt could not be verified. Check it again or open the transaction.' });
                }
            } else if (action === 'withdraw') {
                const hash = await withdrawProfileCredit(contracts, provider, wallet, state.quote, isCurrent);
                if (isCurrent()) setState({ hash });
            } else {
                const quote = await readProfileCredit(contracts, provider, wallet);
                if (isCurrent()) setState({ quote });
            }
        } catch (error) {
            let message = 'Credit could not be verified. Select your profile wallet on Base Sepolia and check again.';
            if (error.code === 4001 || error.code === 'ACTION_REJECTED') message = 'Wallet request cancelled.';
            else if (error.transactionHash) message = 'Check the transaction receipt before reviewing another withdrawal.';
            else if (error.message === 'Review the current withdrawable credit.') message = 'Your credit changed. Check the latest amount before withdrawing.';
            else if (error.message === 'Wait for your pending wallet transaction before withdrawing.') message = error.message;
            if (isCurrent()) setState({ error: message, hash: error.transactionHash, submitted: state.submitted });
        } finally { if (isCurrent()) busy.current = false; }
    }
    return <section className="profile-gallery-panel p-6 mb-4" aria-labelledby="ordinary-credit-heading">
        <h3 id="ordinary-credit-heading" className="text-xl font-bold">{archived ? 'Earlier auction credit' : 'Auction credit'}</h3>
        <p className="profile-gallery-description">{archived ? 'Check test ETH held for this wallet by the earlier Base Sepolia auction contract.' :
            'Check the test ETH this wallet can withdraw from ArtSoul auctions on Base Sepolia.'}</p>
        <div role="status">
            {state.quote && <p>Available: <strong>{state.quote.amount} test ETH</strong></p>}
            {state.quote && <p>Contract: <span className="break-all">{state.quote.expectedCoreAddress}</span></p>}
            {state.quote && state.quote.expectedCreditWei !== '0' && <p>Withdraw the full credit to <span className="break-all">{wallet}</span>. Your wallet pays test gas.</p>}
            {state.error && <p>{state.error}</p>}
            {state.submitted && <p>Withdrawal submitted. Check its receipt. <a href={'https://sepolia.basescan.org/tx/' + state.submitted.hash} target="_blank" rel="noopener noreferrer">View transaction</a></p>}
            {state.hash && /^0x[0-9a-f]{64}$/i.test(state.hash) && <p>{state.error ? '' : state.status === 'reverted' ? 'Withdrawal reverted. ' :
                state.status === 'replaced' ? 'The wallet used this nonce for another transaction. Check your credit again. ' : 'Withdrawal confirmed. '}
                <a href={'https://sepolia.basescan.org/tx/' + state.hash} target="_blank" rel="noopener noreferrer">View transaction</a></p>}
        </div>
        <div className="flex flex-wrap gap-3 mt-4">
            {state.submitted ? <button type="button" className="btn-secondary" disabled={state.pending} onClick={() => act('receipt')}>Check receipt</button> :
                <button type="button" className="btn-secondary" disabled={state.pending} onClick={() => act('check')}>Check credit</button>}
            {!state.submitted && state.quote && state.quote.expectedCreditWei !== '0' &&
                <button type="button" className="btn-main" disabled={state.pending} onClick={() => act('withdraw')}>Review withdrawal in wallet</button>}
        </div>
        {state.pending && <p role="status">{state.quote ? 'Checking your wallet request…' : 'Checking credit…'}</p>}
    </section>;
}

export function ProfileAuctionCredit({ wallet }) {
    const [source, setSource] = React.useState(() => pendingArchive(wallet) ? 'earlier' : 'current');
    let active;
    try { active = window.ArtSoulContracts?.getConfiguredOrdinaryIssuer?.(); } catch {}
    const archived = !active || source === 'earlier';
    return <>
        {active && <label>Base Sepolia auction contract <select value={source} onChange={event => setSource(event.target.value)}>
            <option value="current">Current auctions</option>
            <option value="earlier">Earlier auctions</option>
        </select></label>}
        <OrdinaryCredit wallet={wallet} archived={archived} key={wallet + (archived ? '-earlier' : '-current')} />
    </>;
}
