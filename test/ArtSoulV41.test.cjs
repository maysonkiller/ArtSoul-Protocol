const { expect } = require("chai");
const hre = require("hardhat");
const { ethers } = require("ethers");

const { artifacts, network } = hre;

const BPS = 10_000n;
const DEPOSIT_BPS = 1_000n;
const PLATFORM_FEE_BPS = 250n;
const ARTIST_ROYALTY_BPS = 750n;
const DEFAULT_ARTIST_BPS = 8_000n;
const DEFAULT_PLATFORM_BPS = 2_000n;
const DURATION_24H = 24 * 60 * 60;
const DURATION_36H = 36 * 60 * 60;
const DURATION_48H = 48 * 60 * 60;
const SETTLEMENT_WINDOW = 24 * 60 * 60;
const ANTI_SNIPING_WINDOW = 10 * 60;
const ANTI_SNIPING_EXTENSION = 10 * 60;
const MAX_TOTAL_EXTENSION = 60 * 60;
const MIN_DEPOSIT = ethers.parseEther("0.01");
const MIN_INCREMENT_ABSOLUTE = ethers.parseEther("0.01");
const ONE_ETH = ethers.parseEther("1");
const TWO_ETH = ethers.parseEther("2");

const ERROR_SIGNATURES = {
  ActiveAuctionExists: "ActiveAuctionExists()",
  AuctionNotActive: "AuctionNotActive()",
  ArtworkAlreadyMinted: "ArtworkAlreadyMinted()",
  AuctionAlreadyFinalized: "AuctionAlreadyFinalized()",
  AuctionNotEnded: "AuctionNotEnded()",
  BidderCannotSelfOutbid: "BidderCannotSelfOutbid()",
  CreatorCannotBid: "CreatorCannotBid()",
  EmptyMetadataURI: "EmptyMetadataURI()",
  EnforcedPause: "EnforcedPause()",
  GenesisAlreadyMinted: "GenesisAlreadyMinted()",
  GenesisSoldOut: "GenesisSoldOut()",
  InvalidAuctionDuration: "InvalidAuctionDuration()",
  IncorrectSettlementPayment: "IncorrectSettlementPayment(uint256)",
  NotArtworkCreator: "NotArtworkCreator()",
  NotAuctionWinner: "NotAuctionWinner()",
  NotTokenOwner: "NotTokenOwner()",
  NothingToWithdraw: "NothingToWithdraw()",
  OwnableUnauthorizedAccount: "OwnableUnauthorizedAccount(address)",
  PriceBelowCanonicalFloor: "PriceBelowCanonicalFloor(uint256)",
  ProjectNFTAlreadyMinted: "ProjectNFTAlreadyMinted()",
  ResaleUnavailable: "ResaleUnavailable()",
  SettlementStillActive: "SettlementStillActive()",
  SettlementExpired: "SettlementExpired()",
  TransferFailed: "TransferFailed()",
  UnauthorizedCore: "UnauthorizedCore()",
};

let provider;

function ceilDiv(value, denominator) {
  if (value === 0n) return 0n;
  return ((value - 1n) / denominator) + 1n;
}

function expectedDeposit(bidAmount) {
  const percentageDeposit = ceilDiv(bidAmount * DEPOSIT_BPS, BPS);
  return percentageDeposit > MIN_DEPOSIT ? percentageDeposit : MIN_DEPOSIT;
}

function expectedNextBid(highestBid) {
  const percentIncrement = ceilDiv(highestBid * 250n, BPS);
  const increment =
    percentIncrement > MIN_INCREMENT_ABSOLUTE
      ? percentIncrement
      : MIN_INCREMENT_ABSOLUTE;
  return highestBid + increment;
}

function hashFor(label) {
  return ethers.keccak256(ethers.toUtf8Bytes(label));
}

async function getProvider() {
  if (provider === undefined) {
    provider = new ethers.BrowserProvider(network.provider);
  }

  return provider;
}

async function getSigners() {
  const browserProvider = await getProvider();
  const addresses = await browserProvider.send("eth_accounts", []);
  return Promise.all(addresses.map((address) => browserProvider.getSigner(address)));
}

async function deployContract(name, signer, args = []) {
  const artifact = await artifacts.readArtifact(name);
  const factory = new ethers.ContractFactory(
    artifact.abi,
    artifact.bytecode,
    signer
  );
  const contract = await factory.deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

async function mine(txPromise) {
  const tx = await txPromise;
  return tx.wait();
}

async function txTimestamp(txPromise) {
  const receipt = await mine(txPromise);
  const browserProvider = await getProvider();
  const block = await browserProvider.getBlock(receipt.blockNumber);
  return { receipt, timestamp: BigInt(block.timestamp) };
}

async function increaseTime(seconds) {
  await network.provider.send("evm_increaseTime", [seconds]);
  await network.provider.send("evm_mine");
}

async function mineAt(timestamp) {
  await network.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
  await network.provider.send("evm_mine");
}

async function latestTimestamp() {
  const block = await network.provider.send("eth_getBlockByNumber", [
    "latest",
    false,
  ]);
  return BigInt(block.timestamp);
}

async function ethBalance(address) {
  const balance = await network.provider.send("eth_getBalance", [address, "latest"]);
  return BigInt(balance);
}

function collectErrorData(value, seen = new Set()) {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") {
    return value.startsWith("0x") ? [value] : [];
  }
  if (typeof value !== "object" || seen.has(value)) return [];

  seen.add(value);

  let data = [];
  for (const key of Object.keys(value)) {
    data = data.concat(collectErrorData(value[key], seen));
  }
  return data;
}

async function expectRevert(promise, errorName) {
  try {
    const result = await promise;
    if (result !== undefined && typeof result.wait === "function") {
      await result.wait();
    }
  } catch (error) {
    if (errorName === undefined) return;

    const signature = ERROR_SIGNATURES[errorName];
    const selector = signature === undefined ? undefined : ethers.id(signature).slice(0, 10);
    const text = [
      error.message,
      error.shortMessage,
      error.revert?.name,
      error.reason,
      JSON.stringify(error.info ?? {}),
    ].join(" ");
    const data = collectErrorData(error);

    expect(
      text.includes(errorName) ||
        (selector !== undefined &&
          data.some((entry) => entry.toLowerCase().startsWith(selector)))
    ).to.equal(true, `Expected revert ${errorName}, got ${text}`);
    return;
  }

  throw new Error(`Expected revert${errorName === undefined ? "" : ` ${errorName}`}`);
}

async function findEvents(receipt, contract, eventName) {
  const address = (await contract.getAddress()).toLowerCase();
  const events = [];

  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== address) continue;

    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed?.name === eventName) {
        events.push(parsed);
      }
    } catch (_) {
      // Ignore logs from inherited interfaces that this contract cannot parse.
    }
  }

  return events;
}

async function expectEvent(receipt, contract, eventName) {
  const events = await findEvents(receipt, contract, eventName);
  expect(events.length, `Expected ${eventName}`).to.be.greaterThan(0);
  return events[0];
}

async function deployProtocol() {
  const [owner, artist, bidder, bidder2, buyer, treasury, outsider, ...rest] =
    await getSigners();

  const nft = await deployContract("ArtSoulNFT", owner);
  const projectNFT = await deployContract("ArtSoulProjectNFT", owner);
  const core = await deployContract("ArtSoulCore", owner, [
    await nft.getAddress(),
    await projectNFT.getAddress(),
    await treasury.getAddress(),
  ]);

  await mine(nft.connect(owner).setCore(await core.getAddress()));
  await mine(projectNFT.connect(owner).setCore(await core.getAddress()));

  return {
    owner,
    artist,
    bidder,
    bidder2,
    buyer,
    treasury,
    outsider,
    rest,
    nft,
    projectNFT,
    core,
  };
}

async function registerArtwork(core, artist, metadata = "ipfs://artwork-1") {
  const receipt = await mine(core.connect(artist).registerArtwork(metadata));
  const event = await expectEvent(receipt, core, "ArtworkRegistered");
  expect(event.args.artworkId).to.equal(1n);
  expect(event.args.creator).to.equal(await artist.getAddress());
  expect(event.args.metadataURI).to.equal(metadata);
  return 1n;
}

async function createAuction(
  core,
  artist,
  artworkId = 1n,
  startPrice = ONE_ETH,
  duration = DURATION_24H
) {
  const receipt = await mine(
    core.connect(artist).createAuction(artworkId, startPrice, duration)
  );
  await expectEvent(receipt, core, "AuctionCreated");
  return 1n;
}

async function createBidAndEndAuction(ctx, bidAmount = ONE_ETH) {
  const { core, artist, bidder } = ctx;
  await registerArtwork(core, artist);
  await createAuction(core, artist);

  const deposit = await core.requiredDepositForBid(bidAmount);
  await mine(core.connect(bidder).placeBid(1, bidAmount, { value: deposit }));

  await increaseTime(DURATION_24H + 1);
  const { timestamp } = await txTimestamp(core.endAuction(1));

  return { bidAmount, deposit, endedAt: timestamp };
}

async function settlePrimaryAuction(ctx, bidAmount = ONE_ETH) {
  const { core, bidder } = ctx;
  const { deposit } = await createBidAndEndAuction(ctx, bidAmount);
  const requiredPayment = bidAmount - deposit;
  const receipt = await mine(
    core.connect(bidder).settleAuction(1, { value: requiredPayment })
  );

  return { deposit, requiredPayment, receipt };
}

describe("ArtSoul V4.1 protocol", function () {
  it("rehearses the prototype deployment CLI and both Core bindings on a local Base Sepolia chain", async function () {
    this.timeout(60_000);
    const { execFile } = require("node:child_process");
    const { mkdtemp, writeFile, rm, rmdir } = require("node:fs/promises");
    const { tmpdir } = require("node:os");
    const { join, resolve } = require("node:path");
    const { promisify } = require("node:util");
    const { createProvider } = require("hardhat/internal/core/providers/construction");
    const signer = ethers.Wallet.createRandom();
    const treasury = ethers.Wallet.createRandom().address;
    const chain = {
      ...hre.config.networks.hardhat, chainId: 84532, forking: undefined,
      accounts: [{ privateKey: signer.privateKey, balance: ONE_ETH.toString() }]
    };
    const evm = await createProvider({ ...hre.config, networks: { hardhat: chain } }, "hardhat", artifacts);
    const reader = new ethers.BrowserProvider(evm);
    const rpc = await hre.run("node:create-server", { provider: evm, hostname: "127.0.0.1", port: 0 });
    const dir = await mkdtemp(join(tmpdir(), "artsoul-deployment-"));
    const config = join(dir, "hardhat.config.cjs");
    try {
      const { port } = await rpc.listen();
      const options = {
        solidity: "0.8.24", paths: { artifacts: hre.config.paths.artifacts },
        networks: { "base-sepolia": { url: `http://127.0.0.1:${port}` } }
      };
      await writeFile(config, `module.exports = ${JSON.stringify(options)}`);
      const { stdout } = await promisify(execFile)(process.execPath, [resolve(__dirname, "../scripts/deploy.js")], {
        cwd: dir, timeout: 40_000, windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot || "", HARDHAT_CONFIG: config, HARDHAT_NETWORK: "base-sepolia",
          PRIVATE_KEY: signer.privateKey, TREASURY_ADDRESS: treasury, DEPLOY_DRY_RUN: "0"
        }
      });
      const output = Object.fromEntries(stdout.split(/\r?\n/).filter(line => line.startsWith("ARTSOUL_"))
        .map(line => line.split("=")));
      const address = [output.ARTSOUL_NFT_ADDRESS, output.ARTSOUL_PROJECT_NFT_ADDRESS, output.ARTSOUL_CORE_ADDRESS];
      const actions = ["NFT_DEPLOY", "PROJECT_NFT_DEPLOY", "CORE_DEPLOY", "NFT_SET_CORE", "PROJECT_NFT_SET_CORE"];
      for (const [nonce, action] of actions.entries()) {
        const hash = output[`ARTSOUL_${action}_TX`];
        const receipt = await reader.getTransactionReceipt(hash);
        const tx = await reader.getTransaction(hash);
        expect(receipt.status).to.equal(1);
        expect(receipt.blockNumber).to.equal(Number(output[`ARTSOUL_${action}_BLOCK`]));
        expect(tx.from).to.equal(signer.address);
        expect(tx.chainId).to.equal(84532n);
        expect(tx.nonce).to.equal(nonce);
        if (nonce < 3) {
          expect(receipt.contractAddress).to.equal(address[nonce]);
          expect(await reader.getCode(address[nonce])).not.to.equal("0x");
        } else {
          expect(tx.to).to.equal(address[nonce - 3]);
        }
      }
      expect(await reader.getTransactionCount(signer.address)).to.equal(5);
      const [nft, projectNft, core] = await Promise.all(["ArtSoulNFT", "ArtSoulProjectNFT", "ArtSoulCore"]
        .map(async (name, index) => new ethers.Contract(address[index], (await artifacts.readArtifact(name)).abi, reader)));
      expect(await nft.core()).to.equal(address[2]);
      expect(await projectNft.core()).to.equal(address[2]);
      expect(await core.nftContract()).to.equal(address[0]);
      expect(await core.projectNFT()).to.equal(address[1]);
      expect(await core.treasury()).to.equal(treasury);
    } finally {
      reader.destroy();
      await rpc.close();
      await rm(config, { force: true });
      await rmdir(dir);
    }
  });

  describe("artwork registration", function () {
    it("stores creator and metadata, and starts unminted", async function () {
      const { core, artist } = await deployProtocol();

      await registerArtwork(core, artist, "ipfs://metadata");
      const artwork = await core.artworks(1);

      expect(artwork.creator).to.equal(await artist.getAddress());
      expect(artwork.metadataURI).to.equal("ipfs://metadata");
      expect(artwork.minted).to.equal(false);
      expect(artwork.canonicalFloor).to.equal(0n);
      expect(artwork.activeAuctionId).to.equal(0n);
    });

    it("rejects empty metadata", async function () {
      const { core, artist } = await deployProtocol();

      await expectRevert(
        core.connect(artist).registerArtwork(""),
        "EmptyMetadataURI"
      );
    });
  });

  describe("auction creation", function () {
    it("allows only creator and only 24h/36h/48h durations", async function () {
      const { core, artist, outsider } = await deployProtocol();

      await registerArtwork(core, artist);

      await expectRevert(
        core.connect(outsider).createAuction(1, ONE_ETH, DURATION_24H),
        "NotArtworkCreator"
      );

      await expectRevert(
        core.connect(artist).createAuction(1, ONE_ETH, 12 * 60 * 60),
        "InvalidAuctionDuration"
      );

      await createAuction(core, artist, 1, ONE_ETH, DURATION_24H);

      const durations = [DURATION_36H, DURATION_48H];
      for (const [index, duration] of durations.entries()) {
        await mine(core.connect(artist).registerArtwork(`ipfs://extra-${index}`));
        const receipt = await mine(
          core.connect(artist).createAuction(index + 2, ONE_ETH, duration)
        );
        await expectEvent(receipt, core, "AuctionCreated");
      }
    });

    it("blocks duplicate active auction and already minted artwork auction", async function () {
      const first = await deployProtocol();
      await registerArtwork(first.core, first.artist);
      await createAuction(first.core, first.artist);

      await expectRevert(
        first.core.connect(first.artist).createAuction(1, ONE_ETH, DURATION_24H),
        "ActiveAuctionExists"
      );

      const settled = await deployProtocol();
      await settlePrimaryAuction(settled);
      await expectRevert(
        settled.core
          .connect(settled.artist)
          .createAuction(1, ONE_ETH, DURATION_24H),
        "ArtworkAlreadyMinted"
      );
    });
  });

  describe("bid logic and withdrawals", function () {
    it("calculates deposit and minimum increment correctly", async function () {
      const { core, artist, bidder } = await deployProtocol();

      expect(await core.requiredDepositForBid(ethers.parseEther("0.02"))).to.equal(
        MIN_DEPOSIT
      );
      expect(await core.requiredDepositForBid(ONE_ETH)).to.equal(
        expectedDeposit(ONE_ETH)
      );

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      expect(await core.minimumBid(1)).to.equal(ONE_ETH);

      await mine(
        core
          .connect(bidder)
          .placeBid(1, ONE_ETH, { value: expectedDeposit(ONE_ETH) })
      );

      expect(await core.minimumBid(1)).to.equal(expectedNextBid(ONE_ETH));
    });

    it("blocks creator self-bid and bidder self-outbid", async function () {
      const { core, artist, bidder } = await deployProtocol();

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      await expectRevert(
        core
          .connect(artist)
          .placeBid(1, ONE_ETH, { value: expectedDeposit(ONE_ETH) }),
        "CreatorCannotBid"
      );

      await mine(
        core
          .connect(bidder)
          .placeBid(1, ONE_ETH, { value: expectedDeposit(ONE_ETH) })
      );

      const nextBid = expectedNextBid(ONE_ETH);
      await expectRevert(
        core
          .connect(bidder)
          .placeBid(1, nextBid, { value: expectedDeposit(nextBid) }),
        "BidderCannotSelfOutbid"
      );
    });

    it("moves previous bidder deposit to pull withdrawals", async function () {
      const { core, artist, bidder, bidder2 } = await deployProtocol();
      const bidderAddress = await bidder.getAddress();

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      const firstDeposit = expectedDeposit(ONE_ETH);
      await mine(core.connect(bidder).placeBid(1, ONE_ETH, { value: firstDeposit }));

      const secondBid = expectedNextBid(ONE_ETH);
      const outbidReceipt = await mine(
        core
          .connect(bidder2)
          .placeBid(1, secondBid, { value: expectedDeposit(secondBid) })
      );
      const event = await expectEvent(outbidReceipt, core, "BidDepositWithdrawn");
      expect(event.args.bidder).to.equal(bidderAddress);
      expect(event.args.amount).to.equal(firstDeposit);

      expect(await core.pendingWithdrawals(bidderAddress)).to.equal(firstDeposit);

      const coreBalanceBefore = await ethBalance(await core.getAddress());
      const bidderBalanceBefore = await ethBalance(bidderAddress);
      const receipt = await mine(core.connect(bidder).withdraw());
      const gasCost = receipt.gasUsed * receipt.gasPrice;
      const coreBalanceAfter = await ethBalance(await core.getAddress());
      const bidderBalanceAfter = await ethBalance(bidderAddress);

      expect(coreBalanceAfter).to.equal(coreBalanceBefore - firstDeposit);
      expect(bidderBalanceAfter).to.equal(
        bidderBalanceBefore + firstDeposit - gasCost
      );
      expect(await core.pendingWithdrawals(bidderAddress)).to.equal(0n);
    });

    it("withdraws a historical profile credit to the original creditor after the active issuer changes", async function () {
      const assert = require('node:assert/strict');
      const { archivedCore, readArchivedCredit, requestArchivedWithdrawal, archivedWithdrawalStatus } =
        await import('../src/features/profile/archived-credit.js');
      assert.equal(network.name, 'hardhat');
      const snapshot = await network.provider.send('evm_snapshot');
      try {
        const [artist, bidder, next] = await getSigners(), wallet = (await bidder.getAddress()).toLowerCase();
        const template = await deployContract('ArtSoulCore', artist, ['0xf061f70503c37cf2196a28f4785e524d0fb32538',
          '0xbd17c875962a3cd34f10405234527a41a90a682b', await artist.getAddress()]);
        // The constructor recreates the two deployed immutable values. Restore its original Solidity metadata
        // from the two-provider observation at finalized block 66,672,224. A different executable fails the pin.
        const runtime = await network.provider.send('eth_getCode', [await template.getAddress(), 'latest']);
        const metadata = 'a26469706673582212201f410570eed4ecb8a2cf785c7d0601cc6c1539fc823ef0df74767aba906acc4464736f6c63430008180033';
        const historic = runtime.slice(0, -4 - 2 * parseInt(runtime.slice(-4),16)) + metadata;
        await network.provider.send('hardhat_setCode', [archivedCore, historic]);
        const core = template.attach(archivedCore);
        await registerArtwork(core, artist);
        await createAuction(core, artist);
        const deposit = expectedDeposit(ONE_ETH), higher = expectedNextBid(ONE_ETH);
        await mine(core.connect(bidder).placeBid(1, ONE_ETH, { value: deposit }));
        await mine(core.connect(next).placeBid(1, higher, { value: expectedDeposit(higher) }));

        let sends = 0, pending = false, recipient = wallet;
        const localChain = await network.provider.send('eth_chainId');
        const provider = { request: async ({ method, params = [] }) => {
          if (method === 'eth_accounts') return [wallet];
          if (method === 'eth_chainId') return '0x14a34';
          if (method === 'eth_sendTransaction') {
            const [tx] = params;
            assert.deepEqual([tx.from,tx.to,tx.chainId,tx.value,tx.data], [wallet,archivedCore,'0x14a34','0x0','0x3ccfd60b']);
            sends++;
            return network.provider.send(method, [{ ...tx, chainId: localChain }]);
          }
          if (method === 'eth_getTransactionByHash') return { ...await network.provider.send(method,params), chainId: '0x14a34' };
          if (method === 'eth_getTransactionReceipt') return pending ? null : { ...await network.provider.send(method,params), from: recipient };
          if (method === 'eth_getTransactionCount' && params[1] === 'finalized' && pending) return '0x0';
          return network.provider.send(method, params);
        } };
        const quote = await readArchivedCredit(provider, wallet);
        assert.equal(quote.expectedCreditWei, deposit.toString());
        await assert.rejects(requestArchivedWithdrawal(provider, wallet, { ...quote, expectedCoreAddress: await template.getAddress() }, () => true));
        await assert.rejects(requestArchivedWithdrawal(provider, wallet, { ...quote, expectedCreditWei: '1' }, () => true));
        await assert.rejects(requestArchivedWithdrawal(provider, wallet, quote, () => false));
        assert.equal(sends, 0);
        const before = await ethBalance(wallet);
        const submitted = await requestArchivedWithdrawal(provider, wallet, quote, () => true);
        pending = true;
        assert.equal(await archivedWithdrawalStatus(provider, wallet, submitted), 'pending');
        pending = false;
        recipient = await next.getAddress();
        await assert.rejects(archivedWithdrawalStatus(provider, wallet, submitted), /does not match/);
        recipient = wallet;
        assert.equal(await archivedWithdrawalStatus(provider, wallet, submitted), 'confirmed');
        const receipt = await network.provider.send('eth_getTransactionReceipt', [submitted.hash]);
        assert.equal(receipt.logs.length, 0);
        assert.equal(await ethBalance(wallet), before + deposit - BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice));
        assert.equal((await readArchivedCredit(provider, wallet)).expectedCreditWei, '0');
        await assert.rejects(requestArchivedWithdrawal(provider, wallet, quote, () => true));
        assert.equal(sends, 1);
        await network.provider.send('hardhat_setCode', [archivedCore, '0x00']);
        await assert.rejects(readArchivedCredit(provider, wallet), /could not be verified/);
      } finally { await network.provider.send('evm_revert', [snapshot]); }
    });

    it("keeps withdrawal protected against reentrancy", async function () {
      const { core, artist, bidder2 } = await deployProtocol();

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      const reentrant = await deployContract(
        "ReentrantWithdrawer",
        bidder2,
        [await core.getAddress()]
      );

      const firstDeposit = expectedDeposit(ONE_ETH);
      await mine(reentrant.bid(1, ONE_ETH, { value: firstDeposit }));

      const secondBid = expectedNextBid(ONE_ETH);
      await mine(
        core
          .connect(bidder2)
          .placeBid(1, secondBid, { value: expectedDeposit(secondBid) })
      );

      expect(await core.pendingWithdrawals(await reentrant.getAddress())).to.equal(
        firstDeposit
      );
      await expectRevert(reentrant.withdrawWithReentry(), "TransferFailed");
      expect(await core.pendingWithdrawals(await reentrant.getAddress())).to.equal(
        firstDeposit
      );
    });
  });

  describe("anti-sniping", function () {
    it("extends a late bid by 10 minutes and emits AuctionExtended", async function () {
      const { core, artist, bidder } = await deployProtocol();

      await registerArtwork(core, artist);
      await createAuction(core, artist);
      const before = await core.auctions(1);

      await increaseTime(DURATION_24H - ANTI_SNIPING_WINDOW + 60);

      const receipt = await mine(
        core
          .connect(bidder)
          .placeBid(1, ONE_ETH, { value: expectedDeposit(ONE_ETH) })
      );
      const event = await expectEvent(receipt, core, "AuctionExtended");

      expect(event.args.oldEndTime).to.equal(before.endTime);
      expect(event.args.newEndTime).to.equal(
        before.endTime + BigInt(ANTI_SNIPING_EXTENSION)
      );

      const after = await core.auctions(1);
      expect(after.totalExtension).to.equal(BigInt(ANTI_SNIPING_EXTENSION));
    });

    it("enforces the 60 minute maximum extension cap", async function () {
      const { core, artist, bidder, bidder2, rest } = await deployProtocol();
      const bidders = [bidder, bidder2, ...rest];

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      let bid = ONE_ETH;
      for (let i = 0; i < 6; i++) {
        const auction = await core.auctions(1);
        const targetDelta =
          Number(auction.endTime - (await latestTimestamp())) -
          ANTI_SNIPING_WINDOW +
          60;
        if (targetDelta > 0) {
          await increaseTime(targetDelta);
        }

        if (i > 0) bid = expectedNextBid(bid);
        await mine(
          core
            .connect(bidders[i])
            .placeBid(1, bid, { value: expectedDeposit(bid) })
        );
      }

      const capped = await core.auctions(1);
      expect(capped.totalExtension).to.equal(BigInt(MAX_TOTAL_EXTENSION));
      expect(capped.endTime).to.equal(
        capped.originalEndTime + BigInt(MAX_TOTAL_EXTENSION)
      );
    });
  });

  describe("auction ending and settlement", function () {
    it("keeps bidding and closing disjoint at the exact block timestamp", async function () {
      const { core, artist, bidder } = await deployProtocol();
      await registerArtwork(core, artist);
      await createAuction(core, artist);
      const { endTime } = await core.auctions(1);
      const value = expectedDeposit(ONE_ETH);
      for (const offset of [-1n, 0n, 1n]) {
        await mineAt(endTime + offset);
        const blockTag = await network.provider.send("eth_blockNumber");
        const bid = () => core.connect(bidder).placeBid.staticCall(1, ONE_ETH, { value, blockTag });
        const close = () => core.endAuction.staticCall(1, { blockTag });
        if (offset < 0n) {
          await bid();
          await expectRevert(close(), "AuctionNotEnded");
        } else {
          await expectRevert(bid(), "AuctionNotActive");
          await close();
        }
      }
    });

    it("gives a winner 24 hours from delayed finalization and accepts payment at the deadline", async function () {
      const { core, nft, artist, bidder } = await deployProtocol();
      await registerArtwork(core, artist);
      await createAuction(core, artist);
      const deposit = expectedDeposit(ONE_ETH);
      await mine(core.connect(bidder).placeBid(1, ONE_ETH, { value: deposit }));
      const { endTime } = await core.auctions(1);
      await mineAt(endTime + 3600n);
      const { timestamp: endedAt } = await txTimestamp(core.endAuction(1));
      const deadline = (await core.auctions(1)).settlementDeadline;
      expect(deadline).to.equal(endedAt + BigInt(SETTLEMENT_WINDOW));
      expect(endedAt > endTime).to.equal(true);
      const due = ONE_ETH - deposit;
      // Observe both available actions against exactly the same pending state.
      for (const offset of [-1n, 0n, 1n]) {
        await mineAt(deadline + offset);
        const blockTag = await network.provider.send("eth_blockNumber");
        const pay = () => core.connect(bidder).settleAuction.staticCall(1, { value: due, blockTag });
        const close = () => core.claimSettlementDefault.staticCall(1, { blockTag });
        if (offset <= 0n) {
          await pay();
          await expectRevert(close(), "SettlementStillActive");
        } else {
          await expectRevert(pay(), "SettlementExpired");
          await close();
        }
      }
      expect(await nft.totalSupply()).to.equal(0n);
      await mine(core.claimSettlementDefault(1));
      expect((await core.artworks(1)).canonicalFloor).to.equal(0n);
      expect(await nft.totalSupply()).to.equal(0n);
    });

    it("creates settlement pending state and 24h deadline", async function () {
      const ctx = await deployProtocol();
      const { core } = ctx;

      const { endedAt, bidAmount } = await createBidAndEndAuction(ctx);
      const auction = await core.auctions(1);

      expect(auction.status).to.equal(2n);
      expect(auction.highestBid).to.equal(bidAmount);
      expect(auction.settlementDeadline).to.equal(
        endedAt + BigInt(SETTLEMENT_WINDOW)
      );
    });

    it("settles only by winner, lazy mints NFT, creates floor, and routes fees", async function () {
      const ctx = await deployProtocol();
      const { core, nft, artist, bidder, outsider, treasury } = ctx;
      const artistAddress = await artist.getAddress();
      const bidderAddress = await bidder.getAddress();
      const treasuryAddress = await treasury.getAddress();

      const { deposit, bidAmount } = await createBidAndEndAuction(ctx);
      const requiredPayment = bidAmount - deposit;

      await expectRevert(
        core.connect(outsider).settleAuction(1, { value: requiredPayment }),
        "NotAuctionWinner"
      );

      const receipt = await mine(
        core.connect(bidder).settleAuction(1, { value: requiredPayment })
      );
      await expectEvent(receipt, core, "SettlementCompleted");
      await expectEvent(receipt, core, "CanonicalFloorUpdated");

      expect(await nft.ownerOf(1)).to.equal(bidderAddress);
      expect(await nft.artworkToToken(1)).to.equal(1n);
      expect(await nft.tokenToArtwork(1)).to.equal(1n);
      expect(await nft.tokenCreator(1)).to.equal(artistAddress);

      const artwork = await core.artworks(1);
      expect(artwork.minted).to.equal(true);
      expect(artwork.canonicalFloor).to.equal(bidAmount);
      expect(artwork.tokenId).to.equal(1n);

      const royaltyInfo = await nft.royaltyInfo(1, ONE_ETH);
      expect(royaltyInfo[0]).to.equal(artistAddress);
      expect(royaltyInfo[1]).to.equal((ONE_ETH * ARTIST_ROYALTY_BPS) / BPS);

      expect(await core.pendingWithdrawals(artistAddress)).to.equal(
        bidAmount - (bidAmount * PLATFORM_FEE_BPS) / BPS
      );
      expect(await core.pendingWithdrawals(treasuryAddress)).to.equal(
        (bidAmount * PLATFORM_FEE_BPS) / BPS
      );
    });

    it("settles three auctions against their own deposits at the one-wei boundary", async function () {
      const { core, nft, artist, bidder, treasury } = await deployProtocol();
      const winner = await bidder.getAddress();
      const lots = [];
      for (const price of [MIN_DEPOSIT - 1n, MIN_DEPOSIT, MIN_DEPOSIT + 1n]) {
        const registered = await mine(core.connect(artist).registerArtwork(`ipfs://boundary-${price}`));
        const { artworkId } = (await expectEvent(registered, core, "ArtworkRegistered")).args;
        const created = await mine(core.connect(artist).createAuction(artworkId, price, DURATION_24H));
        const { auctionId } = (await expectEvent(created, core, "AuctionCreated")).args;
        await mine(core.connect(bidder).placeBid(auctionId, price, { value: MIN_DEPOSIT }));
        lots.push({ artworkId, auctionId, price });
      }
      await increaseTime(DURATION_24H + 1);
      for (const { auctionId } of lots) await mine(core.endAuction(auctionId));

      const [below, equal, above] = lots;
      async function settle(lot, value) {
        const receipt = await mine(core.connect(bidder).settleAuction(lot.auctionId, { value }));
        const { args } = await expectEvent(receipt, core, "SettlementCompleted");
        expect(args.auctionId).to.equal(lot.auctionId);
        expect(args.artworkId).to.equal(lot.artworkId);
        expect(args.finalPrice).to.equal(lot.price);
        expect(args.winner).to.equal(winner);
        expect(await nft.ownerOf(args.tokenId)).to.equal(winner);
        expect(await nft.artworkToToken(lot.artworkId)).to.equal(args.tokenId);
        expect((await core.artworks(lot.artworkId)).canonicalFloor).to.equal(lot.price);
        expect((await core.auctions(lot.auctionId)).depositLocked).to.equal(0n);
      }

      await settle(below, 0n);
      expect(await core.pendingWithdrawals(winner)).to.equal(1n);

      // The winner already has one wei in credit and a third deposit in escrow.
      await expectRevert(core.connect(bidder).settleAuction(above.auctionId), "IncorrectSettlementPayment");
      for (const lot of [equal, above]) {
        expect((await core.auctions(lot.auctionId)).depositLocked).to.equal(MIN_DEPOSIT);
        expect((await core.artworks(lot.artworkId)).canonicalFloor).to.equal(0n);
        expect(await nft.artworkToToken(lot.artworkId)).to.equal(0n);
      }
      expect(await core.pendingWithdrawals(winner)).to.equal(1n);
      expect(await nft.totalSupply()).to.equal(1n);
      await settle(above, 1n);
      await settle(equal, 0n);

      const proceeds = await core.pendingWithdrawals(await artist.getAddress());
      const fees = await core.pendingWithdrawals(await treasury.getAddress());
      const excess = await core.pendingWithdrawals(winner);
      expect(proceeds + fees).to.equal(below.price + equal.price + above.price);
      expect(excess).to.equal(1n);
      expect(await ethBalance(await core.getAddress())).to.equal(proceeds + fees + excess);
      expect(await core.successfulSettlements()).to.equal(3n);
      expect(await nft.totalSupply()).to.equal(3n);
    });

    it("defaults only after deadline without minting or creating floor", async function () {
      const ctx = await deployProtocol();
      const { core, nft, artist, treasury } = ctx;
      const artistAddress = await artist.getAddress();
      const treasuryAddress = await treasury.getAddress();

      const { deposit } = await createBidAndEndAuction(ctx);

      await expectRevert(core.claimSettlementDefault(1), "SettlementStillActive");
      const pendingAuction = await core.auctions(1);
      const defaultDelta = Number(
        pendingAuction.settlementDeadline - (await latestTimestamp()) + 1n
      );
      if (defaultDelta > 0) {
        await increaseTime(defaultDelta);
      } else {
        await mineAt(pendingAuction.settlementDeadline + 1n);
      }

      const receipt = await mine(core.claimSettlementDefault(1, { gasLimit: 500000 }));
      await expectEvent(receipt, core, "SettlementDefaulted");

      const artwork = await core.artworks(1);
      expect(artwork.minted).to.equal(false);
      expect(artwork.canonicalFloor).to.equal(0n);
      expect(artwork.activeAuctionId).to.equal(0n);
      expect(await nft.totalSupply()).to.equal(0n);

      expect(await core.pendingWithdrawals(artistAddress)).to.equal(
        (deposit * DEFAULT_ARTIST_BPS) / BPS
      );
      expect(await core.pendingWithdrawals(treasuryAddress)).to.equal(
        (deposit * DEFAULT_PLATFORM_BPS) / BPS
      );

      const relaunch = await mine(
        core.connect(artist).createAuction(1, ONE_ETH, DURATION_24H)
      );
      await expectEvent(relaunch, core, "AuctionCreated");
    });
  });

  describe("resale rules", function () {
    it("reprices an active listing in either direction, accepts the exact floor, and rejects prices below it", async function () {
      const ctx = await deployProtocol();
      const { core, nft, bidder, buyer } = ctx;
      const seller = await bidder.getAddress();
      await settlePrimaryAuction(ctx);
      await mine(nft.connect(bidder).approve(await core.getAddress(), 1));
      await mine(core.connect(bidder).listResale(1, TWO_ETH));

      for (const price of [ethers.parseEther("3"), ethers.parseEther("1.5"), ONE_ETH]) {
        const previousPrice = (await core.resaleListings(1)).price;
        const receipt = await mine(core.connect(bidder).listResale(1, price));
        const listed = await expectEvent(receipt, core, "ResaleListed");
        expect(listed.args.tokenId).to.equal(1n);
        expect(listed.args.seller).to.equal(seller);
        expect(listed.args.price).to.equal(price);

        const listing = await core.resaleListings(1);
        expect(listing.active).to.equal(true);
        expect(listing.seller).to.equal(seller);
        expect(listing.price).to.equal(price);
        expect(await nft.ownerOf(1)).to.equal(seller);
        expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
        await expectRevert(
          core.connect(buyer).buyResale(1, { value: previousPrice }),
          "IncorrectSettlementPayment"
        );
      }

      await expectRevert(
        core.connect(bidder).listResale(1, ONE_ETH - 1n),
        "PriceBelowCanonicalFloor"
      );
      const preserved = await core.resaleListings(1);
      expect(preserved.active).to.equal(true);
      expect(preserved.seller).to.equal(seller);
      expect(preserved.price).to.equal(ONE_ETH);
      expect(await nft.ownerOf(1)).to.equal(seller);
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);

      await mine(core.connect(buyer).buyResale(1, { value: ONE_ETH }));
      expect(await nft.ownerOf(1)).to.equal(await buyer.getAddress());
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
    });

    it("prevents the creator, administrator, and other accounts from repricing the collector's listing", async function () {
      const ctx = await deployProtocol();
      const { core, nft, bidder, artist, owner, buyer, outsider } = ctx;
      const seller = await bidder.getAddress();
      await settlePrimaryAuction(ctx);
      await mine(nft.connect(bidder).approve(await core.getAddress(), 1));
      await mine(core.connect(bidder).listResale(1, TWO_ETH));

      for (const account of [artist, owner, buyer, outsider]) {
        await expectRevert(core.connect(account).listResale(1, ONE_ETH), "NotTokenOwner");
      }
      const listing = await core.resaleListings(1);
      expect(listing.active).to.equal(true);
      expect(listing.seller).to.equal(seller);
      expect(listing.price).to.equal(TWO_ETH);
      expect(await nft.ownerOf(1)).to.equal(seller);
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
    });

    it("allows only the seller to cancel, blocks repeat cancellation and purchase, and permits relisting", async function () {
      const ctx = await deployProtocol();
      const { core, nft, bidder, artist, owner, buyer, outsider, treasury } = ctx;
      const seller = await bidder.getAddress();
      await settlePrimaryAuction(ctx);
      await mine(nft.connect(bidder).approve(await core.getAddress(), 1));
      await mine(core.connect(bidder).listResale(1, TWO_ETH));
      const recipients = await Promise.all([bidder, artist, treasury].map(account => account.getAddress()));
      const creditsBefore = await Promise.all(recipients.map(address => core.pendingWithdrawals(address)));

      for (const account of [artist, owner, buyer, outsider]) {
        await expectRevert(core.connect(account).cancelResale(1), "NotTokenOwner");
      }
      expect((await core.resaleListings(1)).active).to.equal(true);
      await mine(core.connect(bidder).cancelResale(1));
      expect((await core.resaleListings(1)).active).to.equal(false);
      await expectRevert(core.connect(bidder).cancelResale(1), "ResaleUnavailable");
      await expectRevert(core.connect(buyer).buyResale(1, { value: TWO_ETH }), "ResaleUnavailable");
      expect(await nft.ownerOf(1)).to.equal(seller);
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
      expect(await Promise.all(recipients.map(address => core.pendingWithdrawals(address))))
        .to.deep.equal(creditsBefore);

      const relistPrice = ethers.parseEther("1.5");
      const relistReceipt = await mine(core.connect(bidder).listResale(1, relistPrice));
      await expectEvent(relistReceipt, core, "ResaleListed");
      const relisted = await core.resaleListings(1);
      expect(relisted.active).to.equal(true);
      expect(relisted.seller).to.equal(seller);
      expect(relisted.price).to.equal(relistPrice);
      await mine(core.connect(buyer).buyResale(1, { value: relistPrice }));
      expect(await nft.ownerOf(1)).to.equal(await buyer.getAddress());
      expect((await core.resaleListings(1)).active).to.equal(false);
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
    });

    it("rejects below-floor resale and settles above-floor resale with royalty and platform fee", async function () {
      const ctx = await deployProtocol();
      const { core, nft, artist, bidder, buyer, treasury } = ctx;
      const artistAddress = await artist.getAddress();
      const bidderAddress = await bidder.getAddress();
      const buyerAddress = await buyer.getAddress();
      const treasuryAddress = await treasury.getAddress();

      await settlePrimaryAuction(ctx);
      await mine(nft.connect(bidder).approve(await core.getAddress(), 1));

      await expectRevert(
        core.connect(bidder).listResale(1, ONE_ETH - 1n),
        "PriceBelowCanonicalFloor"
      );

      const listingReceipt = await mine(core.connect(bidder).listResale(1, TWO_ETH));
      await expectEvent(listingReceipt, core, "ResaleListed");

      const artistBefore = await core.pendingWithdrawals(artistAddress);
      const treasuryBefore = await core.pendingWithdrawals(treasuryAddress);

      const resaleReceipt = await mine(
        core.connect(buyer).buyResale(1, { value: TWO_ETH })
      );
      const resale = await expectEvent(resaleReceipt, core, "ResaleCompleted");
      expect(resale.args.seller).to.equal(bidderAddress);
      expect(resale.args.buyer).to.equal(buyerAddress);
      expect(resale.args.royaltyAmount).to.equal(
        (TWO_ETH * ARTIST_ROYALTY_BPS) / BPS
      );
      expect(resale.args.platformFee).to.equal(
        (TWO_ETH * PLATFORM_FEE_BPS) / BPS
      );

      expect(await nft.ownerOf(1)).to.equal(buyerAddress);
      expect(await core.pendingWithdrawals(artistAddress)).to.equal(
        artistBefore + (TWO_ETH * ARTIST_ROYALTY_BPS) / BPS
      );
      expect(await core.pendingWithdrawals(treasuryAddress)).to.equal(
        treasuryBefore + (TWO_ETH * PLATFORM_FEE_BPS) / BPS
      );
      expect(await core.pendingWithdrawals(bidderAddress)).to.equal(
        TWO_ETH -
          (TWO_ETH * ARTIST_ROYALTY_BPS) / BPS -
          (TWO_ETH * PLATFORM_FEE_BPS) / BPS
      );
    });
  });

  describe("ProjectNFT / Genesis", function () {
    it("mints only through Core with eligibility hash and blocks duplicates", async function () {
      const { core, projectNFT, bidder } = await deployProtocol();
      const bidderAddress = await bidder.getAddress();
      const eligibilityHash = hashFor("eligible-bidder");

      await expectRevert(
        projectNFT.connect(bidder).awardToWinner(bidderAddress, 0, eligibilityHash),
        "UnauthorizedCore"
      );

      await mine(core.recordProjectNFTEligibility(bidderAddress, eligibilityHash));

      const receipt = await mine(core.mintProjectNFT(bidderAddress, eligibilityHash));
      await expectEvent(receipt, core, "ProjectNFTMinted");
      await expectEvent(receipt, projectNFT, "GenesisNFTAwarded");

      expect(await projectNFT.ownerOf(1)).to.equal(bidderAddress);
      expect(await projectNFT.hasMintedGenesis(bidderAddress)).to.equal(true);
      expect(await projectNFT.userGenesisToken(bidderAddress)).to.equal(1n);
      expect(await projectNFT.tokenEligibilityHash(1)).to.equal(eligibilityHash);

      const history = await projectNFT.getOwnershipHistory(1);
      expect(history[0].length).to.equal(1);
      expect(history[0][0]).to.equal(bidderAddress);

      await expectRevert(
        core.mintProjectNFT(bidderAddress, eligibilityHash),
        "ProjectNFTAlreadyMinted"
      );
    });

    it("enforces max supply of 100", async function () {
      const { core, projectNFT, rest } = await deployProtocol();

      const recipients = [];
      for (const signer of rest) {
        recipients.push(await signer.getAddress());
      }
      while (recipients.length < 101) {
        recipients.push(ethers.Wallet.createRandom().address);
      }

      for (let i = 0; i < 100; i++) {
        const eligibilityHash = hashFor(`eligible-${i}`);
        await mine(core.recordProjectNFTEligibility(recipients[i], eligibilityHash));
        await mine(core.mintProjectNFT(recipients[i], eligibilityHash));
      }

      expect(await projectNFT.currentDistributed()).to.equal(100n);

      const overflowHash = hashFor("eligible-overflow");
      await mine(core.recordProjectNFTEligibility(recipients[100], overflowHash));
      await expectRevert(
        core.mintProjectNFT(recipients[100], overflowHash),
        "GenesisSoldOut"
      );
    });
  });

  // Current prototype protections and hazards for C1 review, not replacement acceptance.
  describe("C1 current accounting and authority characterization", function () {
    before(async function () {
      expect(await network.provider.send("eth_chainId")).to.equal("0x7a69");
    });

    async function settlementState(ctx) {
      const { core, nft, artist, bidder, treasury } = ctx;
      const supply = await nft.totalSupply();
      return {
        auction: Array.from(await core.auctions(1)),
        artwork: Array.from(await core.artworks(1)),
        balance: await ethBalance(await core.getAddress()),
        credits: await Promise.all([artist, bidder, treasury].map(async signer =>
          core.pendingWithdrawals(await signer.getAddress()))),
        settlements: await core.successfulSettlements(),
        coreTokenArtwork: await core.tokenToArtwork(1),
        supply,
        nftArtworkToken: await nft.artworkToToken(1),
        nftTokenArtwork: await nft.tokenToArtwork(1),
        tokenCreator: await nft.tokenCreator(1),
        tokenOwner: supply ? await nft.ownerOf(1) : null,
        tokenURI: supply ? await nft.tokenURI(1) : null,
      };
    }

    async function expectAtomicSettlementRevert(ctx, errorName) {
      const before = await settlementState(ctx);
      const deposit = (await ctx.core.auctions(1)).depositLocked;
      const block = BigInt(await network.provider.send("eth_blockNumber"));
      await expectRevert(ctx.core.connect(ctx.bidder).settleAuction(1, {
        value: ONE_ETH - deposit,
        gasLimit: 1_000_000,
      }), errorName);
      // Prove execution was attempted, not merely rejected by gas estimation.
      expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(block + 1n);
      expect(await settlementState(ctx)).to.deep.equal(before);
    }

    async function replacementCore(ctx) {
      return deployContract("ArtSoulCore", ctx.owner, [
        await ctx.nft.getAddress(),
        await ctx.projectNFT.getAddress(),
        await ctx.treasury.getAddress(),
      ]);
    }

    it("currently lets a pause consume the winner's funded settlement window", async function () {
      const ctx = await deployProtocol();
      const { core, nft, artist, bidder, treasury, outsider } = ctx;
      const { deposit } = await createBidAndEndAuction(ctx);
      const deadline = (await core.auctions(1)).settlementDeadline;

      await mine(core.pause());
      await expectAtomicSettlementRevert(ctx, "EnforcedPause");
      await mineAt(deadline + 1n);
      const paused = await settlementState(ctx);
      await expectRevert(core.connect(outsider).claimSettlementDefault(1, {
        gasLimit: 1_000_000,
      }), "EnforcedPause");
      expect(await settlementState(ctx)).to.deep.equal(paused);
      await mine(core.unpause());
      expect((await core.auctions(1)).settlementDeadline).to.equal(deadline);
      await expectAtomicSettlementRevert(ctx, "SettlementExpired");

      await mine(core.connect(outsider).claimSettlementDefault(1));
      const auction = await core.auctions(1);
      const artwork = await core.artworks(1);
      expect(auction.status).to.equal(4n);
      expect(auction.settlementDeadline).to.equal(deadline);
      expect(auction.depositLocked).to.equal(0n);
      expect(artwork.minted).to.equal(false);
      expect(artwork.canonicalFloor).to.equal(0n);
      expect(artwork.tokenId).to.equal(0n);
      expect(artwork.activeAuctionId).to.equal(0n);
      expect(await nft.totalSupply()).to.equal(0n);
      expect(await nft.artworkToToken(1)).to.equal(0n);
      expect(await core.successfulSettlements()).to.equal(0n);
      expect(await core.pendingWithdrawals(await bidder.getAddress())).to.equal(0n);
      expect(await core.pendingWithdrawals(await artist.getAddress())).to.equal(deposit * 80n / 100n);
      expect(await core.pendingWithdrawals(await treasury.getAddress())).to.equal(deposit * 20n / 100n);
      expect(await ethBalance(await core.getAddress())).to.equal(deposit);
    });

    it("currently blocks an old settlement until its mint authority is restored", async function () {
      const ctx = await deployProtocol();
      const { core, nft, owner, artist, bidder, treasury } = ctx;
      const { deposit } = await createBidAndEndAuction(ctx);
      const replacement = await replacementCore(ctx);

      await mine(nft.connect(owner).setCore(await replacement.getAddress()));
      await expectAtomicSettlementRevert(ctx, "UnauthorizedCore");
      await mine(nft.connect(owner).setCore(await core.getAddress()));
      expect(await latestTimestamp() < (await core.auctions(1)).settlementDeadline).to.equal(true);
      const receipt = await mine(core.connect(bidder).settleAuction(1, {
        value: ONE_ETH - deposit,
        gasLimit: 1_000_000,
      }));
      await expectEvent(receipt, core, "SettlementCompleted");
      expect((await core.auctions(1)).status).to.equal(3n);
      expect((await core.auctions(1)).depositLocked).to.equal(0n);
      expect((await core.artworks(1)).canonicalFloor).to.equal(ONE_ETH);
      expect(await core.successfulSettlements()).to.equal(1n);
      expect(await core.pendingWithdrawals(await artist.getAddress())).to.equal(ONE_ETH * 9750n / BPS);
      expect(await core.pendingWithdrawals(await treasury.getAddress())).to.equal(ONE_ETH * 250n / BPS);
      expect(await nft.totalSupply()).to.equal(1n);
      expect(await nft.ownerOf(1)).to.equal(await bidder.getAddress());
      expect(await nft.tokenCreator(1)).to.equal(await artist.getAddress());
      expect(await ethBalance(await core.getAddress())).to.equal(ONE_ETH);
    });

    it("currently collides when two Core versions reuse an artwork ID in one NFT", async function () {
      const ctx = await deployProtocol();
      const { core, nft, owner, artist, bidder, bidder2, buyer } = ctx;
      const replacement = await replacementCore(ctx);
      const next = { ...ctx, core: replacement, artist: bidder2, bidder: buyer };
      const deposit = await core.requiredDepositForBid(ONE_ETH);

      // Fund both before advancing time so the old settlement remains timely.
      for (const [current, metadata] of [[ctx, "ipfs://old-core"], [next, "ipfs://new-core"]]) {
        await registerArtwork(current.core, current.artist, metadata);
        await createAuction(current.core, current.artist);
        await mine(current.core.connect(current.bidder).placeBid(1, ONE_ETH, { value: deposit }));
      }
      const end = (await replacement.auctions(1)).endTime;
      await mineAt(end + 1n);
      await mine(core.endAuction(1));
      await mine(replacement.endAuction(1));
      await mine(nft.connect(owner).setCore(await replacement.getAddress()));
      await mine(replacement.connect(buyer).settleAuction(1, { value: ONE_ETH - deposit }));
      const settledReplacement = await settlementState(next);
      expect(settledReplacement.supply).to.equal(1n);
      expect(settledReplacement.tokenCreator).to.equal(await bidder2.getAddress());
      expect(settledReplacement.tokenOwner).to.equal(await buyer.getAddress());
      expect(settledReplacement.tokenURI).to.equal("ipfs://new-core");

      await mine(nft.connect(owner).setCore(await core.getAddress()));
      expect(await latestTimestamp() < (await core.auctions(1)).settlementDeadline).to.equal(true);
      await expectAtomicSettlementRevert(ctx, "ArtworkAlreadyMinted");
      expect(await settlementState(next)).to.deep.equal(settledReplacement);
      const oldArtwork = await core.artworks(1);
      expect(oldArtwork.creator).to.equal(await artist.getAddress());
      expect(oldArtwork.metadataURI).to.equal("ipfs://old-core");
      expect(oldArtwork.minted).to.equal(false);
      expect(oldArtwork.canonicalFloor).to.equal(0n);
      expect((await core.auctions(1)).highestBidder).to.equal(await bidder.getAddress());
      expect((await core.auctions(1)).depositLocked).to.equal(deposit);
      expect(await ethBalance(await core.getAddress())).to.equal(deposit);
    });

    it("preserves funded settlement on substituted payments and consumes it only once", async function () {
      const ctx = await deployProtocol();
      const { core, bidder, outsider } = ctx;
      const { deposit, bidAmount } = await createBidAndEndAuction(ctx);
      const remaining = bidAmount - deposit;
      const funded = await settlementState(ctx);

      for (const [signer, value, error] of [
        [bidder, remaining - 1n, "IncorrectSettlementPayment"],
        [bidder, remaining + 1n, "IncorrectSettlementPayment"],
        [outsider, remaining, "NotAuctionWinner"],
      ]) {
        const block = BigInt(await network.provider.send("eth_blockNumber"));
        await expectRevert(core.connect(signer).settleAuction(1, {
          value, gasLimit: 1_000_000,
        }), error);
        expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(block + 1n);
        expect(await settlementState(ctx)).to.deep.equal(funded);
      }

      await mine(core.connect(bidder).settleAuction(1, { value: remaining }));
      const settled = await settlementState(ctx);
      expect(settled.supply).to.equal(1n);
      expect(settled.settlements).to.equal(1n);
      expect(settled.tokenOwner).to.equal(await bidder.getAddress());
      expect(settled.balance).to.equal(bidAmount);
      expect(settled.credits.reduce((sum, credit) => sum + credit, 0n)).to.equal(bidAmount);

      const block = BigInt(await network.provider.send("eth_blockNumber"));
      await expectRevert(core.connect(bidder).settleAuction(1, {
        value: remaining, gasLimit: 1_000_000,
      }), "AuctionNotEnded");
      expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(block + 1n);
      expect(await settlementState(ctx)).to.deep.equal(settled);
    });

    it("pays only the credited caller once without spending another beneficiary's balance", async function () {
      const ctx = await deployProtocol();
      const { core, owner, outsider, artist, treasury } = ctx;
      await settlePrimaryAuction(ctx);
      const artistAddress = await artist.getAddress();
      const treasuryAddress = await treasury.getAddress();
      const artistCredit = await core.pendingWithdrawals(artistAddress);
      const treasuryCredit = await core.pendingWithdrawals(treasuryAddress);
      const funded = await settlementState(ctx);
      expect(artistCredit > 0n && treasuryCredit > 0n).to.equal(true);

      for (const signer of [owner, outsider]) {
        const block = BigInt(await network.provider.send("eth_blockNumber"));
        await expectRevert(core.connect(signer).withdraw({ gasLimit: 100_000 }), "NothingToWithdraw");
        expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(block + 1n);
        expect(await settlementState(ctx)).to.deep.equal(funded);
      }

      const balanceBefore = await ethBalance(artistAddress);
      const treasuryBalanceBefore = await ethBalance(treasuryAddress);
      const receipt = await mine(core.connect(artist).withdraw());
      const gas = receipt.gasUsed * receipt.gasPrice;
      expect(await ethBalance(artistAddress)).to.equal(balanceBefore + artistCredit - gas);
      expect(await ethBalance(await core.getAddress())).to.equal(funded.balance - artistCredit);
      expect(await core.pendingWithdrawals(artistAddress)).to.equal(0n);
      expect(await core.pendingWithdrawals(treasuryAddress)).to.equal(treasuryCredit);
      expect(await ethBalance(treasuryAddress)).to.equal(treasuryBalanceBefore);

      const withdrawn = await settlementState(ctx);
      const block = BigInt(await network.provider.send("eth_blockNumber"));
      await expectRevert(core.connect(artist).withdraw({ gasLimit: 100_000 }), "NothingToWithdraw");
      expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(block + 1n);
      expect(await settlementState(ctx)).to.deep.equal(withdrawn);
    });
  });

  describe("C1 privileged mint-authority characterization", function () {
    it("currently permits an owner-authorized EOA to mint without settlement until revoked", async function () {
      expect(await network.provider.send("eth_chainId")).to.equal("0x7a69");
      const ctx = await deployProtocol();
      const { core, nft, owner, artist, bidder, outsider, buyer, treasury } = ctx;
      const { deposit, bidAmount } = await createBidAndEndAuction(ctx);
      const coreAddress = await core.getAddress();
      const issuer = await outsider.getAddress();
      const recipient = await buyer.getAddress();
      const unregisteredId = 99n;
      const uri = "ipfs://owner-authorized-without-settlement";
      const readState = async () => ({
        auction: Array.from(await core.auctions(1)),
        artwork: Array.from(await core.artworks(1)),
        unregistered: Array.from(await core.artworks(unregisteredId)),
        artworkCounter: await core.artworkCounter(),
        auctionCounter: await core.auctionCounter(),
        balance: await ethBalance(coreAddress),
        credits: await Promise.all([owner, artist, bidder, outsider, buyer, treasury].map(async signer =>
          core.pendingWithdrawals(await signer.getAddress()))),
        settlements: await core.successfulSettlements(),
        coreTokenArtwork: await core.tokenToArtwork(1),
      });
      const funded = await readState();
      expect(funded.artworkCounter).to.equal(1n);
      expect((await core.artworks(unregisteredId)).creator).to.equal(ethers.ZeroAddress);

      const initialBlock = BigInt(await network.provider.send("eth_blockNumber"));
      await expectRevert(nft.connect(outsider).mint(recipient, uri, unregisteredId, issuer, {
        gasLimit: 1_000_000,
      }), "UnauthorizedCore");
      expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(initialBlock + 1n);
      expect(await readState()).to.deep.equal(funded);
      expect(await nft.totalSupply()).to.equal(0n);
      expect(await nft.artworkToToken(unregisteredId)).to.equal(0n);

      await mine(nft.connect(owner).setCore(issuer));
      expect(await nft.core()).to.equal(issuer);
      const receipt = await mine(nft.connect(outsider).mint(recipient, uri, unregisteredId, issuer));
      const minted = await expectEvent(receipt, nft, "CanonicalArtworkMinted");
      expect(Array.from(minted.args)).to.deep.equal([1n, unregisteredId, issuer, recipient, uri]);
      expect(await readState()).to.deep.equal(funded);
      expect(await nft.totalSupply()).to.equal(1n);
      expect(await nft.artworkToToken(unregisteredId)).to.equal(1n);
      expect(await nft.tokenToArtwork(1)).to.equal(unregisteredId);
      expect(await nft.tokenCreator(1)).to.equal(issuer);
      expect(await nft.ownerOf(1)).to.equal(recipient);
      expect(await nft.tokenURI(1)).to.equal(uri);

      await mine(nft.connect(owner).setCore(coreAddress));
      expect(await nft.core()).to.equal(coreAddress);
      const revokedBlock = BigInt(await network.provider.send("eth_blockNumber"));
      await expectRevert(nft.connect(outsider).mint(recipient, uri, unregisteredId + 1n, issuer, {
        gasLimit: 1_000_000,
      }), "UnauthorizedCore");
      expect(BigInt(await network.provider.send("eth_blockNumber"))).to.equal(revokedBlock + 1n);
      expect(await readState()).to.deep.equal(funded);
      expect(await nft.totalSupply()).to.equal(1n);
      expect(await nft.artworkToToken(unregisteredId + 1n)).to.equal(0n);

      // Revocation stops future mints but cannot undo the token already issued.
      await mine(core.connect(bidder).settleAuction(1, { value: bidAmount - deposit }));
      const artwork = await core.artworks(1);
      expect((await core.auctions(1)).status).to.equal(3n);
      expect((await core.auctions(1)).depositLocked).to.equal(0n);
      expect(artwork.minted).to.equal(true);
      expect(artwork.tokenId).to.equal(2n);
      expect(artwork.canonicalFloor).to.equal(bidAmount);
      expect(await core.tokenToArtwork(2)).to.equal(1n);
      expect(await core.successfulSettlements()).to.equal(1n);
      expect(await ethBalance(coreAddress)).to.equal(bidAmount);
      expect(await core.pendingWithdrawals(await artist.getAddress())).to.equal(bidAmount * 9750n / BPS);
      expect(await core.pendingWithdrawals(await treasury.getAddress())).to.equal(bidAmount * 250n / BPS);
      expect(await nft.totalSupply()).to.equal(2n);
      expect(await nft.artworkToToken(1)).to.equal(2n);
      expect(await nft.tokenToArtwork(2)).to.equal(1n);
      expect(await nft.ownerOf(2)).to.equal(await bidder.getAddress());
      expect(await nft.tokenCreator(2)).to.equal(await artist.getAddress());
      expect(await nft.tokenURI(2)).to.equal(artwork.metadataURI);
      expect(await nft.artworkToToken(unregisteredId)).to.equal(1n);
      expect(await nft.tokenToArtwork(1)).to.equal(unregisteredId);
      expect(await nft.tokenCreator(1)).to.equal(issuer);
      expect(await nft.ownerOf(1)).to.equal(recipient);
      expect(await nft.tokenURI(1)).to.equal(uri);
      expect((await core.artworks(unregisteredId)).creator).to.equal(ethers.ZeroAddress);
      expect(await core.tokenToArtwork(1)).to.equal(0n);
    });
  });

  describe("security and invalid transitions", function () {
    it("blocks unauthorized NFT mint and owner-only core wiring", async function () {
      const { nft, projectNFT, artist, bidder } = await deployProtocol();
      const artistAddress = await artist.getAddress();
      const bidderAddress = await bidder.getAddress();

      await expectRevert(
        nft.connect(artist).mint(artistAddress, "ipfs://bad", 1, artistAddress),
        "UnauthorizedCore"
      );

      await expectRevert(
        nft.connect(artist).setCore(bidderAddress),
        "OwnableUnauthorizedAccount"
      );

      await expectRevert(
        projectNFT.connect(artist).setCore(bidderAddress),
        "OwnableUnauthorizedAccount"
      );
    });

    it("enforces pause behavior and invalid settlement transitions", async function () {
      const { core, artist, bidder } = await deployProtocol();

      await mine(core.pause());
      await expectRevert(
        core.connect(artist).registerArtwork("ipfs://paused"),
        "EnforcedPause"
      );
      await mine(core.unpause());

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      await expectRevert(core.connect(bidder).settleAuction(1), "AuctionNotEnded");

      await increaseTime(DURATION_24H + 1);
      await mine(core.endAuction(1));

      await expectRevert(core.endAuction(1), "AuctionAlreadyFinalized");
    });

    it("keeps no-bid auctions reusable without minting", async function () {
      const { core, nft, artist } = await deployProtocol();

      await registerArtwork(core, artist);
      await createAuction(core, artist);

      await increaseTime(DURATION_24H + 1);
      await mine(core.endAuction(1));

      const artwork = await core.artworks(1);
      const auction = await core.auctions(1);
      expect(auction.status).to.equal(4n);
      expect(artwork.minted).to.equal(false);
      expect(artwork.canonicalFloor).to.equal(0n);
      expect(artwork.activeAuctionId).to.equal(0n);
      expect(await nft.totalSupply()).to.equal(0n);
    });
  });
});
