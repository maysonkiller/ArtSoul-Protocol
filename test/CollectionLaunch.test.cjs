const assert = require('node:assert/strict');
const { artifacts, network } = require('hardhat');
const { ethers } = require('ethers');
let provider, signers, creator, treasury, start;
const ZERO = ethers.ZeroHash;
const eth = ethers.parseEther;
async function tx(promise) { return (await promise).wait(); }
async function deploy(name, args = [], signer = creator) {
  const artifact = await artifacts.readArtifact(name);
  const contract = await new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}
async function time(timestamp) {
  await network.provider.send('evm_setNextBlockTimestamp', [timestamp]);
  await network.provider.send('evm_mine');
}
async function fail(promise, name) {
  await assert.rejects(async () => { const result = await promise; if (result?.wait) await result.wait(); }, error => {
    if (!name) return true;
    const encoded = ethers.id(`${name}()`).slice(0, 10);
    return String(error).includes(name) || JSON.stringify(error, (_, value) => typeof value === 'bigint' ? String(value) : value).includes(encoded);
  });
}
function phase(overrides = {}) {
  return {kind: 0, start, end: start + 100, allocation: 10, walletLimit: 10, price: eth('0.01'), merkleRoot: ZERO,
    enabled: true, rollover: false, priceSource: 0, fallbackEnabled: false, fallbackPrice: 0, ...overrides};
}
async function installRegistry(rpc) {
  const {rehearsalCore, rehearsalCoreHash, rehearsalProtocolTreasury} = await import('../src/config/base-sepolia-rehearsal.js');
  const {rehearsalNft} = await import('../scripts/rehearsal-review/deployment.mjs');
  const fields = {protocolTreasury: rehearsalProtocolTreasury, ecosystemTreasury: '0x3fe14c4D6CAAA783ad1Ed0421B5d2cb9ec110597',
    adminSecurity: '0x9D83e47aDEb4b8924FF1563d900D10F8FE5c1c59', nft: rehearsalNft, refundBatchLimit: 8, refundTransferGas: 30000};
  const core = await artifacts.readArtifact('OrdinaryPayoutMarket');
  const runtime = ethers.getBytes(core.deployedBytecode);
  const layout = require('../docs/architecture/C1_ORDINARY_PAYOUT_STORAGE.json').contracts[core.sourceName + ':' + core.contractName];
  for (const field of layout.immutables) for (const {start} of field.bytecodeReferences) {
    runtime.set(ethers.getBytes(ethers.toBeHex(fields[field.name], 32)), start);
  }
  assert.equal(ethers.keccak256(runtime), rehearsalCoreHash);
  await rpc('hardhat_setCode', [rehearsalCore, ethers.hexlify(runtime)]);
}
async function launch(max = 30) {
  const registry = await deploy('SettledArtworkSourceFixture');
  return deploy('CollectionLaunch', ['Fixture', 'FIX', 'ipfs://fixture/', max, creator.address, treasury.address, creator.address, 550, registry.target]);
}
async function configured(phases, max = 30) {
  const collection = await launch(max);
  for (const p of phases) await tx(collection.addPhase(p));
  await tx(collection.lockConfiguration());
  await time(start);
  return collection;
}
describe('Additive Collection Launch security and accounting', function () {
  this.timeout(90000);
  beforeEach(async () => {
    await network.provider.send('hardhat_reset');
    provider = new ethers.BrowserProvider(network.provider, undefined, {cacheTimeout: -1});
    provider.pollingInterval = 10;
    signers = await Promise.all((await provider.send('eth_accounts', [])).map(a => provider.getSigner(a)));
    [creator, treasury] = signers;
    start = Number((await network.provider.send('eth_getBlockByNumber', ['latest', false])).timestamp) + 100;
  });

  it('locks terms before funding and enforces access, allocation and chronological phases', async () => {
    const c = await launch(10);
    await fail(c.connect(signers[2]).addPhase(phase()));
    await fail(c.addPhase(phase({allocation: 11})), 'InvalidConfiguration');
    await tx(c.addPhase(phase({allocation: 5})));
    await fail(c.addPhase(phase({allocation: 5, start: start + 90})), 'InvalidConfiguration');
    await fail(c.mintPhase(0, 1, 0, [], await creator.getAddress(), {value: eth('0.01')}), 'NotLocked');
    await tx(c.lockConfiguration());
    await fail(c.addPhase(phase()), 'Locked');
    await fail(c.lockConfiguration(), 'Locked');
    await fail(c.connect(signers[2]).pause());
  });

  it('executes the collection builder exports for both public auction formats and verifies the original lock after mint', async () => {
    const {createFirstArtworkDraft, createAuctionMintDraft} = await import('../src/features/collections/launch-config.js');
    const {prepareDeploymentReview, preparePhaseCallReview, expectedPhaseCommitment} = await import('../src/features/collections/phase-call-review.js');
    const {rehearsalCore, rehearsalProtocolTreasury} = await import('../src/config/base-sepolia-rehearsal.js');
    const {collectionDeploymentRequest, estimateCollectionCreation, submitCollectionCreation, checkCollectionCreation} =
      await import('../src/features/collections/deployment-wallet.js');
    const {reviewNextCollectionPhase, submitNextCollectionPhase} = await import('../src/features/collections/phase-wallet.js');
    const {verifyBuyerCollection, readBuyerMarket, reviewBuyerAction, submitBuyerAction, confirmBuyerAction} =
      await import('../src/features/collections/buyer-market.js');
    const {readCollectionLockReceipt} = await import('../scripts/read-collection-opening-receipts.mjs');
    const rpc = (method, params) => network.provider.send(method, params);
    const chain = BigInt(await rpc('eth_chainId', []));
    assert.equal(chain, 31337n);
    await installRegistry(rpc);
    // The wallet sees the rehearsal network. Transactions are mined exclusively in the disposable local chain.
    async function walletRpc(method, params) {
      if (method === 'eth_chainId') return '0x14a34';
      if (method === 'eth_estimateGas' || method === 'eth_sendTransaction') {
        assert.equal(params[0].chainId, '0x14a34');
        return rpc(method, [{...params[0], chainId: ethers.toQuantity(chain)}]);
      }
      const result = await rpc(method, params);
      if (method === 'eth_getTransactionByHash' && result) return {...result, chainId: '0x14a34'};
      return result;
    }
    for (const makeDraft of [createFirstArtworkDraft, createAuctionMintDraft]) {
      const draft = makeDraft();
      Object.assign(draft, {name: 'Studio', maxSupply: 4, description: 'A test series.', holderRights: 'Personal display.'});
      draft.media.metadataBaseURI = 'ipfs://fixture/';
      const openingStart = Number((await provider.getBlock('latest')).timestamp) + 120;
      const date = offset => new Date((openingStart + offset) * 1000).toISOString();
      Object.assign(draft.phases[0], {allocation: 1, startAt: date(0), endAt: date(100)});
      draft.phases[0].pricing.priceEth = '0.000000000000000031';
      Object.assign(draft.phases[1], {allocation: 3, walletLimit: 2, startAt: date(100), endAt: date(200)});
      draft.deploymentReview = {symbol: 'STU', creator: creator.address, royaltyReceiver: signers[4].address};
      const review = prepareDeploymentReview(JSON.stringify(draft));
      const artifact = await artifacts.readArtifact(review.template);
      assert.deepEqual(review.constructorInputs.map(input => input.name),
        artifact.abi.find(item => item.type === 'constructor').inputs.map(input => input.name));
      const bundled = require('../public/collection-templates/base-sepolia/' + review.template + '.json');
      assert.deepEqual(bundled, {constructor: artifact.abi.find(item => item.type === 'constructor'), bytecode: artifact.bytecode});
      const request = await collectionDeploymentRequest(JSON.stringify(draft), () => bundled);
      const estimate = await estimateCollectionCreation(request, walletRpc);
      await assert.rejects(estimateCollectionCreation(request, rpc), /Select Base Sepolia/);
      await assert.rejects(estimateCollectionCreation(request, (m,p) => m === 'eth_accounts' ? [signers[2].address] : walletRpc(m,p)), /Select the creator/);
      await assert.rejects(submitCollectionCreation(request, {...estimate, nonce: '0xffff'}, walletRpc, () => assert.fail()), /another transaction/);
      let recorded = false;
      const hash = await submitCollectionCreation(request, estimate, walletRpc, () => { recorded = true; });
      assert.ok(recorded);
      const checked = await checkCollectionCreation(request, estimate.nonce, hash, walletRpc);
      assert.equal(checked.status, 'created');
      assert.equal(checked.address, estimate.address);
      await assert.rejects(checkCollectionCreation({...request, tx: {...request.tx, data: '0xdead'}}, estimate.nonce, hash, walletRpc), /does not match/);
      await assert.rejects(submitCollectionCreation(request, estimate, walletRpc, () => assert.fail()), /another transaction/);
      const collection = new ethers.Contract(checked.address, artifact.abi, creator);
      const readOnly = (m,p) => {
        assert.ok(!['eth_accounts', 'eth_sendTransaction', 'eth_estimateGas'].includes(m));
        return walletRpc(m,p);
      };
      const buyerView = await verifyBuyerCollection(checked.address, hash, readOnly, () => bundled);
      assert.equal(buyerView.name, 'Studio');
      await assert.rejects(verifyBuyerCollection(signers[2].address, hash, readOnly, () => bundled), /does not identify/);
      await assert.rejects(readBuyerMarket(buyerView, readOnly), /locked two-phase launch/);
      assert.equal(await collection.owner(), creator.address);
      assert.equal(await collection.symbol(), 'STU');
      assert.equal(await collection.protocolReceiver(), rehearsalProtocolTreasury);
      assert.equal(await collection.marketplaceRegistry(), rehearsalCore);
      const [royaltyReceiver, royalty] = await collection.royaltyInfo(1, 10000);
      assert.equal(royaltyReceiver, review.template === 'CollectionLaunch' ? signers[4].address : creator.address);
      assert.equal(royalty, BigInt(draft.creatorEarnings.bps));
      const creation = {hash, nonce: estimate.nonce, address: checked.address};
      const next = () => reviewNextCollectionPhase(request, creation, walletRpc);
      const submit = action => submitNextCollectionPhase(request, creation, action, walletRpc, () => {});
      await tx(collection.pause());
      await assert.rejects(next(), /collection is paused/);
      await tx(collection.unpause());
      const noForgeSnapshot = await rpc('evm_snapshot', []);
      await tx(collection.setForge(collection.target));
      await assert.rejects(next(), /forge setting differs/);
      await rpc('evm_revert', [noForgeSnapshot]);
      await assert.rejects(reviewNextCollectionPhase(request, creation, async (m,p) => {
        const answer = await walletRpc(m,p);
        return m === 'eth_getBlockByNumber' && p[0] === 'latest' ? {...answer,timestamp:ethers.toQuantity(openingStart)} : answer;
      }), /opening time has passed/);
      const firstAction = await next();
      assert.equal(firstAction.index, 0);
      assert.equal(firstAction.tx.data, review.phases[0].data);
      await assert.rejects(reviewNextCollectionPhase(request, creation, (m,p) => m === 'eth_accounts' ? [signers[2].address] : walletRpc(m,p)), /current owner/);
      await assert.rejects(reviewNextCollectionPhase(request, creation, (m,p) => m === 'eth_getTransactionCount' && p[1] === 'pending' ? '0xffff' : walletRpc(m,p)), /transaction is pending/);
      await submit(firstAction);
      await assert.rejects(submit(firstAction), /changed/);
      const changed = structuredClone(draft);
      changed.phases[0].pricing.priceEth = '0.000000000000000050';
      const other = await collectionDeploymentRequest(JSON.stringify(changed), () => bundled);
      await assert.rejects(reviewNextCollectionPhase(other, creation, walletRpc), /differs from this draft/);
      // Reconstruct from the original stored draft after only the first confirmation.
      const resumed = await collectionDeploymentRequest(JSON.stringify(draft), () => bundled);
      const secondAction = await reviewNextCollectionPhase(resumed, creation, walletRpc);
      assert.equal(secondAction.index, 1);
      assert.equal(secondAction.tx.data, review.phases[1].data);
      await submit(secondAction);
      const lockAction = await next();
      assert.equal(lockAction.status, 'lock');
      assert.equal(lockAction.tx.data, review.lock.data);
      const locked = await provider.getTransactionReceipt(await submit(lockAction));
      assert.deepEqual(await next(), {status:'locked',index:2});
      await assert.rejects(submit(lockAction), /changed/);
      assert.equal((await readBuyerMarket(buyerView, readOnly)).bidding, false);
      await assert.rejects(readBuyerMarket(buyerView, rpc), /Select Base Sepolia/);
      await assert.rejects(readBuyerMarket(buyerView, (m,p) => m === 'eth_getCode' ? '0x' : readOnly(m,p)), /locked two-phase launch/);
      const useWallet = who => (m,p) => m === 'eth_accounts' ? [who.address] : walletRpc(m,p);
      const execute = async (action, signer, price = '') => {
        const wallet = useWallet(signer);
        const plan = await reviewBuyerAction(buyerView, action, price, signer.address, wallet);
        let asked = 0;
        const proofHash = await submitBuyerAction(buyerView, plan, wallet, () => { asked++; });
        assert.equal(asked, 1);
        await assert.rejects(confirmBuyerAction(buyerView, {...plan,tx:{...plan.tx,nonce:'0xffff'}}, proofHash, readOnly), /does not match/);
        const receipt = await confirmBuyerAction(buyerView, plan, proofHash, readOnly);
        assert.equal(receipt.status, 'confirmed');
        if (receipt.tokenId) assert.deepEqual([receipt.collector, receipt.owner], [signer.address, signer.address]);
        return receipt;
      };
      const winner = signers[2], publicBuyer = signers[3], displaced = signers[4];
      await time(openingStart);
      await assert.rejects(reviewBuyerAction(buyerView, 'bid', '1', winner.address, useWallet(displaced)), /account changed/);
      await assert.rejects(reviewBuyerAction(buyerView, 'bid', ethers.formatEther(5n), winner.address, useWallet(winner)), /reserve/);
      await execute('bid', displaced, ethers.formatEther(100n));
      await execute('bid', winner, ethers.formatEther(420n));
      await assert.rejects(reviewBuyerAction(buyerView, 'bid', '1', winner.address, useWallet(winner)), /unavailable/);
      assert.equal((await readBuyerMarket(buyerView, readOnly, displaced.address)).credits, 100n);
      await execute('withdraw', displaced);
      assert.equal(await collection.credits(displaced.address), 0n);
      await time(openingStart + 105);
      await execute('close', publicBuyer);
      assert.equal(await collection.mintPrice(1), 420n);
      await assert.rejects(reviewBuyerAction(buyerView, 'claim', '', displaced.address, useWallet(displaced)), /unavailable/);
      assert.equal((await execute('claim', winner)).tokenId, '1');
      assert.equal(await collection.ownerOf(1), winner.address);
      assert.equal(await collection.firstCollector(1), winner.address);
      assert.equal((await execute('mint', publicBuyer)).tokenId, '2');
      assert.equal(await collection.ownerOf(2), publicBuyer.address);
      assert.equal(await collection.firstCollector(2), publicBuyer.address);
      const head = await rpc('eth_getBlockByNumber', ['latest', false]);
      const runtime = ethers.keccak256(await rpc('eth_getCode', [collection.target, 'latest']));
      const check = (phases, hash = locked.hash) => readCollectionLockReceipt(rpc, head, collection.target, runtime,
        chain, hash, expectedPhaseCommitment(chain, collection.target, phases));
      assert.equal((await check(review.phases)).transactionHash, locked.hash);
      draft.phases[1].walletLimit = 1;
      await assert.rejects(check(preparePhaseCallReview(JSON.stringify(draft)).phases), /locked different phase terms/);
    }
  });

  it('mints through the free membership flow and restores only an issuer-scoped proof', async () => {
    const hre = require('hardhat');
    const {createProvider} = require('hardhat/internal/core/providers/construction');
    const evm = await createProvider({...hre.config, networks:{hardhat:{...hre.config.networks.hardhat, chainId:84532, forking:undefined}}}, 'hardhat', artifacts);
    const rpc = (method,params) => evm.request({method,params});
    const {createAllowlistMintDraft} = await import('../src/features/collections/launch-config.js');
    const {individualAllowlistProof, readAllowlistManifest} = await import('../src/features/collections/allowlist.js');
    const {collectionDeploymentRequest, bindCollectionAllowlist, estimateCollectionCreation, submitCollectionCreation} = await import('../src/features/collections/deployment-wallet.js');
    const {reviewNextCollectionPhase, submitNextCollectionPhase} = await import('../src/features/collections/phase-wallet.js');
    const {verifyBuyerCollection, readBuyerMarket, reviewBuyerAction, submitBuyerAction, confirmBuyerAction} = await import('../src/features/collections/buyer-market.js');
    await installRegistry(rpc);
    const [artist,member,other,third,outsider] = (await rpc('eth_accounts', [])).map(ethers.getAddress);
    const signerRpc = who => (m,p) => m === 'eth_accounts' ? [who] : rpc(m,p);
    const bundle = () => require('../public/collection-templates/base-sepolia/CollectionLaunch.json');
    const draft = createAllowlistMintDraft();
    Object.assign(draft,{name:'Studio',description:'Edition',holderRights:'Personal display',maxSupply:4});
    draft.media.metadataBaseURI = 'ipfs://fixture/';
    draft.deploymentReview = {symbol:'STU',creator:artist,royaltyReceiver:artist};
    const phase = draft.phases[0];
    phase.eligibility.memberText = [member+', 1',other+', 2',third+', 1'].join('\n');
    for (const price of ['0','0.001']) {
      const start = Number(BigInt((await rpc('eth_getBlockByNumber',['latest',false])).timestamp)) + 100;
      Object.assign(phase,{allocation:4,walletLimit:2,startAt:new Date(start*1000).toISOString(),endAt:new Date((start+3600)*1000).toISOString()});
      phase.pricing.priceEth = price;
      const req = await collectionDeploymentRequest(JSON.stringify(draft), bundle);
      assert.equal(req.review.phases[0].data, null);
      const signer = signerRpc(artist);
      const estimate = await estimateCollectionCreation(req, signer);
      const hash = await submitCollectionCreation(req, estimate, signer, () => {});
      const creation = {address:estimate.address, nonce:estimate.nonce, hash};
      const bound = bindCollectionAllowlist(req, creation.address);
      const manifest = bound.manifest;
      const restored = readAllowlistManifest(JSON.stringify(manifest));
      assert.equal(restored.collection, creation.address);
      assert.throws(() => readAllowlistManifest(JSON.stringify({...manifest, members:manifest.members.slice(1)})), /complete original/);
      const recovered = {...req,memberText:restored.memberText,manifestCollection:restored.collection,manifestRoot:restored.root};
      assert.deepEqual(bindCollectionAllowlist(recovered, creation.address).manifest, manifest);
      assert.throws(() => bindCollectionAllowlist(recovered, outsider), /different collection/);
      await assert.rejects(estimateCollectionCreation(recovered, signer), /existing collection/);
      const configure = async () => {
        const next = await reviewNextCollectionPhase(req, creation, signer);
        await submitNextCollectionPhase(req, creation, next, signer, () => {});
      };
      await configure();
      await assert.rejects(reviewNextCollectionPhase({...req, memberText:member+', 1'}, creation, signer), /differs from this draft/);
      await configure();
      const identity = await verifyBuyerCollection(creation.address, hash, rpc, bundle);
      assert.equal((await readBuyerMarket(identity,rpc)).mint.merkleRoot, manifest.root);
      const proof = individualAllowlistProof(manifest,member);
      await rpc('evm_setNextBlockTimestamp',[start]); await rpc('evm_mine',[]);
      const review = (who,proof) => reviewBuyerAction(identity,'allowlist-mint','',who,signerRpc(who),proof);
      await assert.rejects(review(outsider,proof), /different wallet/);
      await assert.rejects(review(member,{...proof,allowance:2}), /do not match/);
      await assert.rejects(review(member,{...proof,collection:outsider}), /different collection/);
      const plan = await review(member,proof);
      assert.equal(BigInt(plan.tx.value),ethers.parseEther(price));
      const minted = await submitBuyerAction(identity,plan,signerRpc(member),() => {});
      const receipt = await confirmBuyerAction(identity,plan,minted,rpc);
      assert.deepEqual([receipt.status,receipt.tokenId,receipt.collector,receipt.owner],['confirmed','1',member,member]);
      await assert.rejects(review(member,proof), /used/);
    }
  });

  it('passes the operator release gate for all new collection templates', async () => {
    const {rehearseCollectionOperators, requireRestrictedOperators} = require('../scripts/check-collection-operator-policy.cjs');
    const report = await rehearseCollectionOperators({network, artifacts});
    for (const candidate of report.candidates) {
      assert.equal(candidate.directTransfer, true);
      for (const probe of candidate.probes) {
        assert.deepEqual([probe.tokenGrant, probe.portfolioGrant], ['denied-by-policy', 'denied-by-policy']);
      }
    }
    assert.equal(report.forgeWithIndividualConsent, true);
    requireRestrictedOperators(report);
    assert.throws(() => requireRestrictedOperators({...report, candidates: []}));
  });

  it('preserves primary 97.5/2.5, exact payment, wallet limit and lifetime cap', async () => {
    const c = await configured([phase({allocation: 2, walletLimit: 1})], 2);
    const buyer = signers[2], recipient = await buyer.getAddress();
    await fail(c.connect(buyer).mintPhase(0, 1, 0, [], recipient, {value: 1}), 'IncorrectPayment');
    await tx(c.connect(buyer).mintPhase(0, 1, 0, [], recipient, {value: eth('0.01')}));
    assert.equal(await c.ownerOf(1), recipient);
    assert.equal(await c.firstCollector(1), recipient);
    assert.equal(await c.credits(await treasury.getAddress()), eth('0.00025'));
    assert.equal(await c.credits(await creator.getAddress()), eth('0.00975'));
    await fail(c.connect(buyer).mintPhase(0, 1, 0, [], recipient, {value: eth('0.01')}), 'WalletLimitExceeded');
    await tx(c.connect(signers[3]).mintPhase(0, 1, 0, [], await signers[3].getAddress(), {value: eth('0.01')}));
    await fail(c.connect(signers[4]).mintPhase(0, 1, 0, [], recipient, {value: eth('0.01')}), 'SupplyExceeded');
    const royalty = await c.royaltyInfo(1, eth('1'));
    assert.equal(royalty[1], eth('0.055'));
  });

  it('rejects early, expired, disabled and paused phase entry; close remains permissionless', async () => {
    const c = await launch();
    await tx(c.addPhase(phase({enabled: false})));
    await tx(c.lockConfiguration());
    await fail(c.mintPhase(0, 1, 0, [], await creator.getAddress()), 'PhaseUnavailable');
    await time(start);
    await fail(c.mintPhase(0, 1, 0, [], await creator.getAddress()), 'PhaseUnavailable');
    await tx(c.pause());
    await time(start + 100);
    await tx(c.connect(signers[2]).closePhase(0));
    await fail(c.closePhase(0), 'PhaseUnavailable');
    assert.equal((await c.phase(0))[1].closed, true);
  });

  it('binds allowlist proofs to claimant, allowance, collection, chain and phase', async () => {
    const c = await launch();
    const buyer = signers[2], recipient = await buyer.getAddress();
    const leaf = await c.allowlistLeaf(0, recipient, 1);
    const otherPhaseLeaf = await c.allowlistLeaf(1, recipient, 1);
    assert.notEqual(leaf, otherPhaseLeaf);
    const other = await launch();
    assert.notEqual(leaf, await other.allowlistLeaf(0, recipient, 1));
    await tx(c.addPhase(phase({kind: 1, price: 0, merkleRoot: leaf, walletLimit: 1})));
    await tx(c.lockConfiguration()); await time(start);
    await fail(c.connect(signers[3]).mintPhase(0, 1, 1, [], recipient), 'InvalidProof');
    await fail(c.connect(buyer).mintPhase(0, 1, 2, [], recipient), 'InvalidProof');
    await tx(c.connect(buyer).mintPhase(0, 1, 1, [], recipient));
    await fail(c.connect(buyer).mintPhase(0, 1, 1, [], recipient), 'WalletLimitExceeded');
    await time(start + 100);
    await fail(c.connect(signers[3]).mintPhase(0, 1, 1, [], recipient), 'PhaseUnavailable');
  });

  for (const count of [0, 1, 3, 8]) it(`conserves every wei for ${count} bids against three units`, async () => {
    const c = await configured([phase({kind: 2, allocation: 3, walletLimit: 1, price: eth('0.01')})]);
    const amounts = ['0.03', '0.04', '0.02', '0.04', '0.01', '0.08', '0.07', '0.08'].slice(0, count).map(eth);
    let escrow = 0n;
    for (let i = 0; i < count; i++) { await tx(c.connect(signers[i + 2]).bid(0, {value: amounts[i]})); escrow += amounts[i]; }
    await time(start + 100);
    await tx(c.connect(signers[15]).finalizeAuction(0));
    const ranked = amounts.map((amount, index) => ({amount, index})).sort((a, b) => a.amount === b.amount ? a.index - b.index : a.amount > b.amount ? -1 : 1);
    const winning = ranked.slice(0, 3);
    const clearing = count === 0 ? 0n : count < 3 ? eth('0.01') : winning[2].amount;
    const state = (await c.phase(0))[1];
    assert.equal(state.clearingPrice, clearing);
    assert.equal(state.consumed, BigInt(winning.length));
    assert.equal(state.subscribed, count >= 3);
    for (let i = 0; i < count; i++) {
      const bidder = signers[i + 2], address = await bidder.getAddress();
      const wins = winning.some(b => b.index === i);
      assert.equal((await c.bids(0, address)).winner, wins);
      if (wins) {
        await tx(c.connect(bidder).claimAuctionRefund(0));
        const before = await c.credits(address);
        await tx(c.connect(bidder).claimAuctionRefund(0));
        assert.equal(await c.credits(address), before, 'refund cannot duplicate');
        await tx(c.connect(bidder).claimAuction(0, address));
        await fail(c.connect(bidder).claimAuction(0, address), 'AlreadyClaimed');
      } else await fail(c.connect(bidder).claimAuction(0, address), 'NotWinner');
      assert.equal(await c.credits(address), amounts[i] - (wins ? clearing : 0n));
    }
    let liabilities = 0n;
    for (const s of signers.slice(0, count + 2)) liabilities += await c.credits(await s.getAddress());
    assert.equal(liabilities, escrow);
    assert.equal(await provider.getBalance(await c.getAddress()), escrow);
    for (const s of signers.slice(0, count + 2)) {
      if (await c.credits(await s.getAddress())) await tx(c.connect(s).withdrawTo(await s.getAddress()));
    }
    assert.equal(await provider.getBalance(await c.getAddress()), 0n);
    await fail(c.finalizeAuction(0), 'PhaseUnavailable');
  });

  it('rejects duplicate/underfunded/last-block bids and preserves first equal-price bids', async () => {
    const c = await configured([phase({kind: 2, allocation: 1, walletLimit: 1})]);
    await fail(c.connect(signers[2]).bid(0, {value: 1}), 'IncorrectPayment');
    await tx(c.connect(signers[2]).bid(0, {value: eth('0.01')}));
    await fail(c.connect(signers[2]).bid(0, {value: eth('0.02')}), 'AlreadyParticipated');
    await tx(c.connect(signers[3]).bid(0, {value: eth('0.01')}));
    assert.equal((await c.bids(0, await signers[2].getAddress())).winner, true);
    assert.equal(await c.credits(await signers[3].getAddress()), eth('0.01'));
    await time(start + 100);
    await fail(c.connect(signers[4]).bid(0, {value: eth('0.03')}), 'PhaseUnavailable');
  });

  it('allows settlement, claims and withdrawals during pause without accepting new funds', async () => {
    const c = await configured([phase({kind: 2, allocation: 2, walletLimit: 1})]);
    const buyer = signers[2], addr = await buyer.getAddress();
    await tx(c.connect(buyer).bid(0, {value: eth('0.03')}));
    await tx(c.pause());
    await fail(c.connect(signers[3]).bid(0, {value: eth('0.02')}));
    await time(start + 100); await tx(c.finalizeAuction(0));
    await tx(c.connect(buyer).claimAuction(0, addr));
    assert.equal(await c.credits(addr), eth('0.02'));
    await tx(c.connect(buyer).withdrawTo(addr));
    assert.equal(await c.ownerOf(1), addr);
  });

  it('recovers from rejecting payees and blocks withdrawal reentrancy and NFT receiver failures', async () => {
    const c = await configured([phase({kind: 2, allocation: 2, walletLimit: 1})]);
    const attacker = await deploy('LaunchAdversary', [await c.getAddress()]);
    await tx(attacker.bid(0, {value: eth('0.03')}));
    await time(start + 100); await tx(c.finalizeAuction(0));
    await fail(attacker.claim(0, await attacker.getAddress()));
    assert.equal((await c.bids(0, await attacker.getAddress())).claimed, false);
    await tx(attacker.claim(0, await signers[4].getAddress()));
    await fail(attacker.withdraw(await attacker.getAddress(), false));
    assert.equal(await c.credits(await attacker.getAddress()), eth('0.02'));
    await tx(attacker.withdraw(await attacker.getAddress(), true));
    assert.equal(await attacker.reentrySucceeded(), false);
    assert.equal(await c.credits(await attacker.getAddress()), 0n);
  });

  it('rolls unused supply exactly once while reserving unclaimed auction winners', async () => {
    const c = await configured([
      phase({kind: 2, allocation: 2, walletLimit: 1, rollover: true}),
      phase({start: start + 100, end: start + 200, allocation: 3, walletLimit: 10, price: 0})
    ], 5);
    await tx(c.connect(signers[2]).bid(0, {value: eth('0.01')}));
    await time(start + 100);
    await fail(c.mintPhase(1, 1, 0, [], await creator.getAddress()), 'PreviousPhaseOpen');
    await tx(c.finalizeAuction(0));
    assert.equal((await c.phase(1))[1].capacity, 4n);
    await tx(c.mintPhase(1, 4, 0, [], await creator.getAddress()));
    await tx(c.connect(signers[2]).claimAuction(0, await signers[2].getAddress()));
    assert.equal(await c.totalMinted(), 5n);
  });

  it('locks Auction B price linkage and upfront fallback; no price from an empty round', async () => {
    const c = await configured([
      phase({kind: 2, allocation: 2, walletLimit: 1}),
      phase({start: start + 100, end: start + 200, allocation: 3, price: 0, priceSource: 1})
    ]);
    await time(start + 100); await tx(c.finalizeAuction(0));
    await fail(c.mintPrice(1), 'PriceUnavailable');
    await fail(c.mintPhase(1, 1, 0, [], await creator.getAddress()), 'PriceUnavailable');
  });

  function firstArtworkPhases() {
    return [
      phase({kind: 3, allocation: 1, walletLimit: 1, price: eth('1')}),
      phase({start: start + 100, end: start + 200, allocation: 3, price: 0, priceSource: 1})
    ];
  }

  it('reserves token one and its metadata for the paid opening work while later buyers mint at that sale price', async () => {
    const c = await configured(firstArtworkPhases(), 4);
    const [bidder, winner, other] = signers.slice(2, 5);
    await fail(c.bid(0, {value: eth('1')}), 'InvalidConfiguration');
    await tx(c.connect(bidder).bid(0, {value: eth('1')}));
    await tx(c.connect(winner).bid(0, {value: eth('10')}));
    await time(start + 100);
    await tx(c.connect(other).finalizeAuction(0));
    assert.equal(await c.mintPrice(1), eth('10'));
    assert.equal(await c.credits(bidder.address), eth('1'));
    await fail(c.ownerOf(1));
    await fail(c.connect(other).mintPhase(1, 1, 0, [], other.address, {value: eth('1')}), 'IncorrectPayment');
    await tx(c.connect(other).mintPhase(1, 2, 0, [], other.address, {value: eth('20')}));
    assert.equal(await c.ownerOf(2), other.address);
    assert.equal(await c.ownerOf(3), other.address);
    await fail(c.ownerOf(1));
    await fail(c.connect(winner).claimAuction(0, c.target));
    await tx(c.connect(winner).claimAuction(0, winner.address));
    assert.equal(await c.ownerOf(1), winner.address);
    assert.equal(await c.firstCollector(1), winner.address);
    assert.equal(await c.tokenURI(1), 'ipfs://fixture/1');
    await tx(c.connect(other).mintPhase(1, 1, 0, [], other.address, {value: eth('10')}));
    assert.equal(await c.ownerOf(4), other.address);
    assert.equal(await c.totalMinted(), 4n);
    await fail(c.connect(winner).claimAuction(0, winner.address), 'AlreadyClaimed');
  });

  it('keeps every later price linked to a single enabled opening work with no fallback after an empty auction', async () => {
    const [opening, fixed] = firstArtworkPhases();
    const c = await launch(10);
    for (const changes of [{allocation: 2}, {walletLimit: 2}, {rollover: true}, {enabled: false}]) {
      await fail(c.addPhase({...opening, ...changes}), 'InvalidConfiguration');
    }
    await tx(c.addPhase(opening));
    await fail(c.lockConfiguration(), 'InvalidConfiguration');
    for (const changes of [{kind: 3}, {priceSource: 0}, {fallbackEnabled: true, fallbackPrice: eth('1')}]) {
      await fail(c.addPhase({...fixed, ...changes}), 'InvalidConfiguration');
    }
    await tx(c.addPhase(fixed));
    await tx(c.lockConfiguration());
    await time(start + 100);
    await tx(c.closePhase(0));
    await fail(c.mintPrice(1), 'PriceUnavailable');
    await fail(c.mintPhase(1, 1, 0, [], creator.address), 'PriceUnavailable');
    assert.equal(await c.totalMinted(), 0n);
  });

  it('uses the lowest funded winning bid for both the auction editions and the linked public mint', async () => {
    const {readEditionOpeningReceipts} = await import('../scripts/read-collection-opening-receipts.mjs');
    const collection = await configured([
      phase({kind: 2, allocation: 2, walletLimit: 1, price: eth('0.25')}),
      phase({start: start + 100, end: start + 200, allocation: 1, walletLimit: 1, price: 0, priceSource: 1})
    ], 3);
    const [highest, marginal, losing, publicBuyer, refundRecipient] = signers.slice(2, 7);
    const height = await provider.getBlockNumber();
    const [lock] = await collection.queryFilter(collection.filters.ConfigurationLocked(), height - 1, height);
    await tx(collection.connect(losing).bid(0, {value: eth('0.5')}));
    await tx(collection.connect(highest).bid(0, {value: eth('10')}));
    const offered = await tx(collection.connect(marginal).bid(0, {value: eth('1')}));
    await time(start + 100);
    const settled = await tx(collection.finalizeAuction(0));
    assert.equal((await collection.phase(0))[1].clearingPrice, eth('1'));
    assert.equal(await collection.mintPrice(1), eth('1'));

    await tx(collection.connect(highest).claimAuction(0, highest.address));
    const minted = await tx(collection.connect(marginal).claimAuction(0, refundRecipient.address));
    assert.equal(await collection.ownerOf(1), highest.address);
    assert.equal(await collection.ownerOf(2), refundRecipient.address);
    const rpc = (method, params) => network.provider.send(method, params);
    const head = await rpc('eth_getBlockByNumber', ['latest', false]);
    const runtime = ethers.keccak256(await provider.getCode(collection.target));
    const entry = await collection.bids(0, marginal.address);
    const provenance = await readEditionOpeningReceipts(rpc, head, collection.target, runtime, {
      tokenId: 2n, payer: await collection.firstCollector(2), recipient: refundRecipient.address, allocation: 2n,
      reserve: eth('0.25'), bidAmount: entry.amount, sequence: entry.sequence,
      lock: {blockNumber: lock.blockNumber, blockHash: lock.blockHash, transactionIndex: lock.transactionIndex, transactionHash: lock.transactionHash, logIndex: lock.index}
    }, {bid: offered.hash, settlement: settled.hash, issuance: minted.hash});
    assert.equal(provenance.unitPriceWei, eth('1').toString());
    assert.equal(provenance.winners, 2);
    const publicSale = collection.connect(publicBuyer);
    await fail(publicSale.mintPhase(1, 1, 0, [], publicBuyer.address, {value: eth('10')}), 'IncorrectPayment');
    await tx(publicSale.mintPhase(1, 1, 0, [], publicBuyer.address, {value: eth('1')}));
    assert.equal(await collection.ownerOf(3), publicBuyer.address);

    const beforeRefunds = await provider.getBalance(refundRecipient.address);
    for (const [bidder, refund] of [[highest, eth('9')], [losing, eth('0.5')]]) {
      assert.equal(await collection.credits(bidder.address), refund);
      await tx(collection.connect(bidder).withdrawTo(refundRecipient.address));
      assert.equal(await collection.credits(bidder.address), 0n);
    }
    assert.equal(await provider.getBalance(refundRecipient.address) - beforeRefunds, eth('9.5'));
    assert.equal(await provider.getBalance(await collection.getAddress()), eth('3'));
  });

  it('crafts ten owned tokens atomically, rejects duplicates, and emits permanent ancestry', async () => {
    const c = await launch(20);
    await fail(deploy('CollectionForge', ['Forged', 'FORGE', 'ipfs://forged/', creator.address, 10, 2, ethers.id('recipe-10'), creator.address, creator.address, 550]), 'InvalidRecipe');
    const f = await deploy('CollectionForge', ['Forged', 'FORGE', 'ipfs://forged/', await c.getAddress(), 10, 2, ethers.id('recipe-10'), await creator.getAddress(), await creator.getAddress(), 550]);
    await tx(c.setForge(await f.getAddress()));
    await tx(c.addPhase(phase({allocation: 20, walletLimit: 20, price: 0})));
    await tx(c.lockConfiguration()); await time(start);
    const buyer = signers[2], addr = await buyer.getAddress();
    await tx(c.connect(buyer).mintPhase(0, 20, 0, [], addr));
    const ids = Array.from({length: 10}, (_, i) => i + 1);
    await fail(f.connect(buyer).craft(ids, addr), 'UnauthorizedForge');
    await fail(c.connect(buyer).setApprovalForAll(f.target, true));
    await fail(c.connect(signers[3]).setForgeBurnApproval(ids, true), 'UnauthorizedForge');
    await tx(c.connect(buyer).setForgeBurnApproval([1], true));
    await tx(c.connect(buyer).transferFrom(addr, addr, 1));
    assert.equal(await c.forgeBurnApproved(1), false);
    await tx(c.connect(buyer).setForgeBurnApproval([...ids, ...ids.map(id => id + 10)], true));
    await tx(c.connect(buyer).setForgeBurnApproval([1], false));
    await fail(f.connect(buyer).craft(ids, addr), 'UnauthorizedForge');
    await tx(c.connect(buyer).setForgeBurnApproval([1], true));
    await fail(f.connect(buyer).craft(ids.slice(1), addr), 'InvalidIngredients');
    await fail(f.connect(buyer).craft([1, 1, ...ids.slice(2)], addr), 'InvalidIngredients');
    await fail(f.connect(signers[3]).craft(ids, addr), 'NotIngredientOwner');
    const rejecting = await deploy('LaunchAdversary', [await c.getAddress()]);
    await fail(f.connect(buyer).craft(ids, await rejecting.getAddress()));
    assert.equal(await c.ownerOf(1), addr, 'failed output receiver rolls back burns');
    assert.equal(await f.totalMinted(), 0n);
    const receipt = await tx(f.connect(buyer).craft(ids, addr));
    const event = receipt.logs.map(log => { try {return f.interface.parseLog(log);} catch {return null;} }).find(e => e?.name === 'OriginCrafted');
    assert.deepEqual([...event.args.consumedTokenIds], ids.map(BigInt));
    assert.equal(await c.totalSupply(), 10n); assert.equal(await c.totalMinted(), 20n);
    assert.equal(await f.ownerOf(1), addr); assert.equal(await f.forgedBy(1), addr);
    await fail(f.connect(buyer).craft(ids, addr));
    await tx(f.connect(buyer).transferFrom(addr, await signers[3].getAddress(), 1));
    assert.equal(await f.ownerOf(1), await signers[3].getAddress());
    await tx(f.connect(buyer).craft(ids.map(id => id + 10), addr));
    await fail(f.connect(buyer).craft(ids, addr), 'SupplyExceeded');
    await fail(c.connect(buyer).mintPhase(0, 1, 0, [], addr), 'WalletLimitExceeded');
  });
});
