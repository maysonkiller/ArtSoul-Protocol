export async function selectedCollectionWallet() {
    if (!await window.ensureWalletConnected?.()) throw new Error('Connect a test wallet to continue.');
    const provider = await window.web3Modal?.getWalletProvider?.();
    if (!provider?.request) throw new Error('Reconnect the selected wallet and try again.');
    return (method, params) => window.requestArtSoulWalletProvider(provider, { method, params });
}

export async function loadCollectionTemplate(name) {
    const response = await fetch('/collection-templates/base-sepolia/' + name + '.json', { credentials: 'omit' });
    if (!response.ok) throw new Error('The reviewed deployment artifact could not be loaded. Try again.');
    return response.json();
}
