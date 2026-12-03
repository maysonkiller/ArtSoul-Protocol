import { React } from '../../entries/react-runtime.js';
import { readProfileCredit, withdrawProfileCredit } from './ordinary-credit.js';

export function OrdinaryCredit({ wallet }) {
    const [state, setState] = React.useState({});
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
    let issuer;
    try { issuer = contracts?.getConfiguredOrdinaryIssuer?.(); } catch { return null; }
    if (!issuer) return null;

    async function act(withdraw) {
        if (busy.current) return;
        const request = ++sequence.current;
        const isCurrent = () => sequence.current === request;
        busy.current = true;
        setState({ pending: true, quote: state.quote });
        try {
            const provider = await window.web3Modal?.getWalletProvider?.();
            if (!isCurrent()) return;
            if (withdraw) {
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
            if (isCurrent()) setState({ error: message, hash: error.transactionHash });
        } finally { if (isCurrent()) busy.current = false; }
    }
    return <section className="profile-gallery-panel p-6 mb-4" aria-labelledby="ordinary-credit-heading">
        <h3 id="ordinary-credit-heading" className="text-xl font-bold">Auction credit</h3>
        <p className="profile-gallery-description">Check the test ETH this wallet can withdraw from ArtSoul auctions on Base Sepolia.</p>
        <div role="status">
            {state.quote && <p>Available: <strong>{state.quote.amount} test ETH</strong></p>}
            {state.quote && state.quote.expectedCreditWei !== '0' && <p>Withdraw the full credit to <span className="break-all">{wallet}</span>. Your wallet pays test gas.</p>}
            {state.error && <p>{state.error}</p>}
            {state.hash && /^0x[0-9a-f]{64}$/i.test(state.hash) && <p>{state.error ? '' : 'Withdrawal confirmed. '}
                <a href={'https://sepolia.basescan.org/tx/' + state.hash} target="_blank" rel="noopener noreferrer">View transaction</a></p>}
        </div>
        <div className="flex flex-wrap gap-3 mt-4">
            <button type="button" className="btn-secondary" disabled={state.pending} onClick={() => act(false)}>Check credit</button>
            {state.quote && state.quote.expectedCreditWei !== '0' &&
                <button type="button" className="btn-main" disabled={state.pending} onClick={() => act(true)}>Review withdrawal in wallet</button>}
        </div>
        {state.pending && <p role="status">{state.quote ? 'Checking your wallet request…' : 'Checking credit…'}</p>}
    </section>;
}
