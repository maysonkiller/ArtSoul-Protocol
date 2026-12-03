import { parseUserEthAmount } from '../auction/eth-amount.js';

export async function selectedWallet(provider, wallet) {
    if (!provider?.request || !/^0x[0-9a-f]{40}$/i.test(wallet) || /^0x0{40}$/i.test(wallet)) {
        throw new Error('Connect your wallet to check its auction credit.');
    }
    const [accounts, chain] = await Promise.all([
        provider.request({ method: 'eth_accounts' }), provider.request({ method: 'eth_chainId' })
    ]);
    if (Number(chain) !== 84532) throw new Error('Select Base Sepolia in your wallet and check the credit again.');
    if (accounts?.[0]?.toLowerCase() !== wallet.toLowerCase()) throw new Error('Your account changed. Open the profile for your connected wallet.');
}

export async function readProfileCredit(contracts, provider, wallet) {
    const issuer = contracts.getConfiguredOrdinaryIssuer();
    if (!issuer) throw new Error('The ordinary auction contracts are unavailable.');
    await selectedWallet(provider, wallet);
    await contracts.init(provider, { passiveWallet: wallet });
    const scope = { expectedChainId: 84532, expectedWallet: wallet,
        expectedCoreAddress: issuer.core_address, expectedNftAddress: issuer.nft_address };
    const raw = await contracts.getPendingWithdrawal(wallet, scope);
    await contracts.assertExpectedWallet(scope);
    const credit = /^0(?:\.0+)?$/.test(raw) ? { wei: 0n, eth: '0' } : parseUserEthAmount(raw);
    return { ...scope, expectedCreditWei: credit.wei.toString(), amount: credit.eth };
}

export async function withdrawProfileCredit(contracts, provider, wallet, quote, isCurrent) {
    const issuer = contracts.getConfiguredOrdinaryIssuer();
    if (!issuer || !quote || quote.expectedCreditWei === '0' || quote.expectedWallet.toLowerCase() !== wallet.toLowerCase() ||
        quote.expectedCoreAddress !== issuer.core_address || quote.expectedNftAddress !== issuer.nft_address ||
        quote.expectedChainId !== 84532) throw new Error('Check the current credit before withdrawing.');
    await selectedWallet(provider, wallet);
    if (!isCurrent()) throw new Error('Check the credit again in your connected profile.');
    // The adapter reopens this exact pair, verifies the live credit against the
    // reviewed wei and checks the account again immediately before sending.
    return contracts.withdraw({ ...quote, isCurrent });
}
