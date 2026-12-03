const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const hre = require('hardhat');
const {createProvider} = require('hardhat/internal/core/providers/construction');
const {ethers} = require('ethers');

// All calls stay inside a fresh, unforked EVM. Reproducing the creation
// address exercises the production adapter's exact issuer allowlist.
async function createOrdinaryBrowser() {
    const {rehearsalCore, rehearsalNft} = await import('../../scripts/rehearsal-review/deployment.mjs');
    // The browser checks the age of the latest block against its wall clock.
    // A long-running suite may have loaded Hardhat's initial date minutes ago.
    const localChain = {...hre.config.networks.hardhat, chainId:84532, forking:undefined, initialDate:new Date().toISOString()};
    const evm = await createProvider({...hre.config, networks:{hardhat:localChain}}, 'hardhat', hre.artifacts);
    const provider = new ethers.BrowserProvider(evm, undefined, {cacheTimeout:-1});
    const accounts = await provider.listAccounts();
    const deploy = async (name, signer, args) => {
        const {abi,bytecode} = await hre.artifacts.readArtifact(name);
        const factory = new ethers.ContractFactory(abi, bytecode, signer);
        return (await factory.deploy(...args)).waitForDeployment();
    };
    const safes = [];
    for (let i=0; i<3; i++) safes.push((await deploy('TreasuryAccountStub', accounts[0], [2])).target);
    const payer = '0xE6d6658DD5013B30Ab8cA9CBD667D0b5a5A1b215';
    await evm.request({method:'hardhat_impersonateAccount', params:[payer]});
    await evm.request({method:'hardhat_setBalance', params:[payer, ethers.toQuantity(ethers.parseEther('2'))]});
    await evm.request({method:'hardhat_setNonce', params:[payer,'0x11']});
    const core = await deploy('OrdinaryPayoutMarket', new ethers.JsonRpcSigner(provider,payer), [...safes,8,30000]);
    await evm.request({method:'hardhat_stopImpersonatingAccount', params:[payer]});
    assert.equal(core.target, rehearsalCore);
    const nft = new ethers.Contract(await core.nft(), (await hre.artifacts.readArtifact('SettledArtworkNFT')).abi, provider);
    assert.equal(nft.target, rehearsalNft);

    let active = accounts[0].address;
    const ethereum = {request: args => ['eth_accounts','eth_requestAccounts'].includes(args.method) ? Promise.resolve([active]) : evm.request(args)};
    const window = {ethereum, web3Modal:{getWalletProvider:() => ethereum}, ensureArtSoulWriteNetwork:async () => true};
    const config = {baseSepolia:{core:core.target,nft:nft.target}};
    const source = fs.readFileSync(path.join(__dirname, '../../contracts-integration.js'), 'utf8').replace(/^import .*;\r?\n/gm,'');
    vm.runInNewContext(source, {ethers, window, ARTSOUL_CONTRACTS:config, console});
    const adapter = window.ArtSoulContracts;
    const selectWallet = async address => { active = address; await adapter.init(ethereum); };
    await selectWallet(active);
    return {evm,provider,core,nft,adapter,accounts,window,selectWallet,close:() => {adapter.provider?.destroy();provider.destroy();}};
}

module.exports = { createOrdinaryBrowser };
