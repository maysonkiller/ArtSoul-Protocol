import { React } from './react-runtime.js';
import { Field } from './collection-components.jsx';

const { useEffect, useRef, useState } = React;
const creationEnabled = import.meta.env.VITE_ARTSOUL_COLLECTION_REHEARSAL === 'true';
const explorer = 'https://sepolia.basescan.org';

async function selectedWallet() {
    if (!await window.ensureWalletConnected?.()) throw new Error('Connect your creator wallet to review the deployment.');
    const provider = await window.web3Modal?.getWalletProvider?.();
    if (!provider?.request) throw new Error('Reconnect the selected wallet and try again.');
    return (method, params) => window.requestArtSoulWalletProvider(provider, { method, params });
}

async function loadTemplate(name) {
    const response = await fetch('/collection-templates/base-sepolia/' + name + '.json', { credentials: 'omit' });
    if (!response.ok) throw new Error('The reviewed deployment artifact could not be loaded. Try again.');
    return response.json();
}

export function CollectionDeploymentWallet({ draftJson, onSaveDraft }) {
    const [stage, setStage] = useState(null);
    const [message, setMessage] = useState('');
    const [hashInput, setHashInput] = useState('');
    const [busy, setBusy] = useState(false);
    const guard = useRef(false);
    const current = useRef(true);
    useEffect(() => {
        current.current = true;
        return () => { current.current = false; };
    }, []);

    async function run(action) {
        if (guard.current) return;
        guard.current = true;
        setBusy(true);
        setMessage('');
        try {
            const api = await import('../features/collections/deployment-wallet.js');
            await action(api);
        } catch (error) {
            setMessage(error?.message || 'The wallet request could not be completed.');
        } finally {
            guard.current = false;
            setBusy(false);
        }
    }

    async function prepare(api) {
        setStage(null);
        const request = await api.collectionDeploymentRequest(draftJson, loadTemplate);
        const saved = JSON.parse(localStorage.getItem(request.key));
        if (saved) {
            setStage({ request, saved });
            setHashInput(saved.hash || '');
            return;
        }
        const estimate = await api.estimateCollectionCreation(request, await selectedWallet());
        setStage({ request, estimate });
    }

    async function submit(api) {
        if (!creationEnabled) return;
        const { request } = stage;
        const retry = stage.saved && !stage.saved.hash;
        const estimate = retry ? stage.saved : stage.estimate;
        if (!estimate) return;
        if (!navigator.locks?.request) throw new Error('Use an HTTPS browser with Web Locks support to protect against duplicate deployment requests.');
        await navigator.locks.request(request.key, async () => {
            const existing = JSON.parse(localStorage.getItem(request.key));
            if (existing && (!retry || existing.hash || existing.nonce !== estimate.nonce)) { await prepare(api); return; }
            const rpc = await selectedWallet();
            const record = { nonce: estimate.nonce, address: estimate.address, hash: '' };
            const saved = () => {
                localStorage.setItem(request.key, JSON.stringify(record));
                setStage({ request, saved: { ...record } });
            };
            try {
                record.hash = await api.submitCollectionCreation(request, estimate, rpc, () => {
                    if (!current.current) throw new Error('The draft changed. Review the current settings.');
                    onSaveDraft();
                    saved();
                });
            } catch (error) {
                if (!retry && (error?.code === 4001 || error?.code === 'ACTION_REJECTED')) {
                    localStorage.removeItem(request.key);
                    setStage(null);
                }
                throw error;
            }
            setHashInput(record.hash);
            saved();
        });
    }

    async function checkReceipt(api) {
        const { request, saved } = stage;
        const hash = (saved.hash || hashInput).trim();
        const result = await api.checkCollectionCreation(request, saved.nonce, hash, await selectedWallet());
        if (result.status === 'pending') { setMessage('Waiting for the receipt. Check again after confirmation.'); return; }
        if (result.status === 'reverted') {
            localStorage.removeItem(request.key);
            setStage(null);
            setMessage('The reviewed transaction reverted. You can get a fresh estimate.');
            return;
        }
        const record = { ...saved, hash, address: result.address };
        localStorage.setItem(request.key, JSON.stringify(record));
        setStage({ request, saved: record, verified: true });
    }

    return <div className="launch-footer" aria-label="Test wallet deployment">
        <h3>Review with a test wallet</h3>
        <p className="launch-help">Check the creator account and get the network’s gas estimate. Creating the contract transfers 0 test ETH. Minting stays closed until its phases are configured and locked.</p>
        {!stage?.saved && <button type="button" disabled={busy} onClick={() => run(prepare)}>{stage ? 'Refresh gas estimate' : 'Review deployment and receipts'}</button>}
        {stage?.estimate && <>
            <dl className="launch-definition">
                <div><dt>Network</dt><dd>Base Sepolia (84532)</dd></div>
                <div><dt>Creator</dt><dd><bdi>{stage.request.tx.from}</bdi></dd></div>
                <div><dt>Expected contract</dt><dd><bdi>{stage.estimate.address}</bdi></dd></div>
                <div><dt>Estimated execution fee</dt><dd>{stage.estimate.gasCost} test ETH · {stage.estimate.gas} gas</dd></div>
            </dl>
            <p className="launch-help">Your wallet shows the final estimate including Base data fees.{creationEnabled ? '' : ' This release provides wallet estimates only. Test deployments open on the rehearsal release.'}</p>
            {creationEnabled && <button type="button" disabled={busy} onClick={() => run(submit)}>Save draft and review creation in wallet</button>}
        </>}
        {stage?.saved && <>
            <p>{stage.verified ? 'Collection contract created. Its mint has not been opened by this transaction.' : 'Creation requested. Check the original receipt before taking another action.'}</p>
            {stage.saved.hash ? <a href={explorer + '/tx/' + stage.saved.hash}>View creation transaction</a> :
                <Field label="Creation transaction hash from wallet activity" value={hashInput} onChange={event => setHashInput(event.target.value)} />}
            {stage.verified ? <p><a href={explorer + '/address/' + stage.saved.address}>{stage.saved.address}</a></p> :
                <button type="button" disabled={busy} onClick={() => run(checkReceipt)}>Check creation receipt</button>}
            {creationEnabled && !stage.saved.hash && <button type="button" disabled={busy} onClick={() => run(submit)}>Review the same creation request again</button>}
        </>}
        <p className="launch-help" role="status">{busy ? 'Checking wallet request…' : message}</p>
    </div>;
}
