# Public testnet capability check

The December 2, 2026 checks below used the ordinary public website and read-only requests. The [entry decision](../testnet/CONTROLLED_BETA_ENTRY.md) governs when to invite participants. The approved entry is open to everyone once the advertised journeys work.

## Active catalog on the existing hosting

The December 3 founder decision keeps the current Vercel and Supabase projects. The interactive testnet will use the replacement Base Sepolia pair for new publications and all default market views. Preserve the prototype records and media in place. Previously shared links should open their original registration in a read-only archive. Keep withdrawals available to earlier creditors against the Core that holds their funds.

Open the [guest gallery](https://artsoul-git-codex-active-sepolia-catalog-maysonkiller-be9112b5.vercel.app/gallery) to view registrations 1 and 2 of the replacement pair. The [read-only archive](https://artsoul-git-codex-active-sepolia-catalog-maysonkiller-be9112b5.vercel.app/gallery?archive=1) preserves 39 earlier works. Both contract generations have works numbered 1 and 2. New artwork and Share links identify the issuing contracts. The older bare links still open their original records.

The two [worker streams](ORDINARY_TESTNET_WORKERS.md) resumed on the existing host. Both advanced their saved checkpoints in the private issuer tables. Each independently checks finalized blocks through two providers. The reviewed auction opening and closing receipts were also retained. Earlier and replacement registrations with identical numbers have separate visibility decisions. The new receipt views, catalog API and browser links retain the issuing pair. The public domain continues to serve the previous release.

At 18:08 UTC the [earlier preview](https://artsoul-i776u481v-maysonkiller-be9112b5.vercel.app/gallery) passed three of the five release checks. At 18:30 UTC, after the two historical streams reached finalized block 66,996,830, [the next release](https://artsoul-g3gkbpwxw-maysonkiller-be9112b5.vercel.app/gallery) passed all five without a wallet. These checks cover browser configuration, live issuer index, signed artwork and mint, full history of work 1 and default-gallery discovery. A separate two-minute server task rechecks the auction and current owner of NFT 1 against two nodes.

At 18:36 UTC the [guest demonstration build](https://artsoul-kjbcaxwku-maysonkiller-be9112b5.vercel.app/gallery) and its branch link each passed all five checks through block 66,999,139. At 18:37 UTC fresh desktop and mobile Chromium sessions each passed seven browser journeys. Share opened the same work in a new tab. Direct visits to earlier works 1 and 2 showed their archive records without trade buttons, while issuer-qualified links showed the new registrations. Both new works have text cards without published artwork images. Work 2 has no verified mint. This demonstration covers guest reads. Bidding, wallet sign-in and payment were outside the check.

The [next demonstration deployment](https://artsoul-18p80vzlg-maysonkiller-be9112b5.vercel.app/gallery) with verified-block ownership passed all five checks on its branch URL at 18:54 UTC. Fresh guest browsers passed all seven desktop and mobile-emulation journeys. Status monitoring then caught a registration worker stop at 18:57 UTC. The NFT worker continued, and the status endpoint returned 503 when its joint evidence expired. A read-only verification of the missing interval preceded the registration worker restart. At 19:01 UTC all five public checks passed again through finalized block 67,006,289. The monitoring window measures availability between those observations.

```sh
node scripts/check-public-pilot-routing.mjs https://artsoul-git-codex-active-sepolia-catalog-maysonkiller-be9112b5.vercel.app --active-catalog
```

At mainnet launch, start a separate Base (8453) catalog and keep Base Sepolia (84532) history available under its original network. The site can retain profiles and licensed media. An artist who wants a mainnet work can reuse those files and register it on the new Core. Its first settlement establishes its mainnet NFT and sale history. Testnet balances, floor prices, ownership and Genesis eligibility never seed mainnet records. [Base networks](https://docs.base.org/get-started/connect-to-base)

## What a visitor could reach

| Journey | Observation on December 2 | Evidence still needed for the public launch |
| --- | --- | --- |
| Explore and view media | Home, gallery, profile, artwork detail, upload, collection builder and protocol help all returned HTTP 200. The normal gallery returned 38 Base Sepolia works and one historic Ethereum Sepolia work. Three cards were labelled audio and two video. One file of each type returned HTTP 200, the expected media type and byte-range support. | In a browser, follow a gallery card from the new issuing pair. Check playback, pause, mute and the timer on the actual device. Serving a file does not exercise playback or wallet sign-in. |
| Publish an artwork, bid, settle and see the NFT | The rehearsal recorded a real new-pair sale. A visitor opening the ordinary artwork 1 link saw the earlier registration starting `0x04d68c`. Both pairs have an artwork 1. The public upload page selected the older Core. | Serve the accepted pair in the browser, show the selected issuer in wallet review and persist its receipts. From the gallery open its card and inspect the creator, First Collector, current owner and sale. Keep previously shared links attached to their original registration. |
| Withdraw or receive a refund | Auction 1 returned the winner's 0.009 test ETH surplus. Auction 2 delivered 0.01 test ETH directly to its outbid collector. Those transactions used the new Core through the rehearsal. The artwork wallet forms in the reviewed checkout remain restricted to the prototype. | Exercise the normal wallet forms against the new issuer. Keep withdrawals against an older Core available to its original creditors, including after switching the active publishing contract. [Receipts and methods](../testnet/ORDINARY_MARKET_REHEARSAL_2026-11-25.md) |
| Launch a collection | The publicly served builder displayed “Local draft / Unpublished” and “Publish unavailable.” It supports planning first-work and edition auctions. A creator can save a draft locally. | Publish each offered format from the website on Base Sepolia. Confirm the phase terms, payment, issuance and collectible on the public buyer and owner views. [Collection implementation and receipt checks](../canon/CHANGELOG_2026-09-20_COLLECTION_LAUNCH.md) |
| Use a free allowlist | The approved scope is free, wallet-bound eligibility. The creator sets the NFT mint price in the collection terms. | Open the published collection link with an eligible and an ineligible wallet. Verify the correct allowance, disclosed NFT price, successful mint receipt and refusal for the ineligible account. |

### Earlier auction withdrawals

The candidate website keeps earlier Base Sepolia credits in **Profile → Activity → Earlier auctions**. With the prototype as the only publishing contract, the earlier credit card appears directly. Its read and withdrawal always target `0x43368f7e2d5f11f4b7e11928d66d3f4a5a4e4cef`. The selection is available to the connected creditor on their own profile and a pending withdrawal can be checked again after a reload.

On December 3, the public Base and PublicNode RPCs agreed on the runtime hash `0xa5409acf771b939445714ede5c8aeeb6db4567a5c759beec807f17f83f874d8b` and the NFT binding at finalized block `66672224` (`0xaab562e9c372ec914097ce16f27323ce1f073d61c7f0ffbce39f62f56ebfadf4`). A local EVM replay using the exact runtime checked an outbid creditor's payment and gas-adjusted balance. This Core pays the calling wallet's entire credit and emits no withdrawal event. The website verifies its runtime, direct wallet call and successful canonical receipt. A receipt that cannot be attributed to that call remains unverified. Hosted wallet acceptance is still outstanding. [Earlier withdrawal implementation](../../contracts/ArtSoulCore.sol)

On the same release, check the following visitor actions before advertising them:

| Action | Acceptance evidence |
| --- | --- |
| Sign in and publish | A new creator connects a test wallet, saves a profile, returns from their wallet and publishes one work. Refresh and switch accounts once to confirm that the original creator retains it. Record the work URL and registration receipt. |
| Resell or transfer a settled NFT | The current owner lists, a different wallet buys, both see the same sale and the correct proceeds, and the First Collector remains identifiable. Verify a direct gift as an ownership change. The rehearsal covered these distinctions locally. A public paid resale still needs a buyer and seller. |
| Support an artist | Verify the recipient, amount and network in the offered wallet path before sending test ETH. Compare the receipt, creator balance change and any history the site promises. Confirm the original creator receives support after the work changes hands. |
| Get help and report a problem | An unsigned visitor can find support. A reporter can submit through the offered route and an authorized moderator can find the case. Verify that complaint details and staff controls are private. Test account switching and mobile playback on the same build. |

ArtSoul Genesis is a mainnet-only release. The public invitation should describe testnet activity and test ETH. Testnet activity creates no Genesis entitlement.

On December 3 the founder removed paid and tradable mint places from the product. Withdrawals of ordinary auction deposits and refunds to outbid collectors remain part of the release checks. [Collection scope decision](../canon/CONTRACT_REWORK_PLAN.md#auction-of-mint-reservations)

On December 2, the Base and PublicNode RPCs agreed on the candidate's state at [finalized block 66,469,006](https://sepolia.basescan.org/block/66469006), hash `0xb84b1096f7974aa6d401f30500627cf47cc72b9c2196ca5e0869628b9ecfc332`. It held two registered works, two auctions and one minted NFT. Token 1's transfer counter was zero. Keep these rehearsal counts separate from visitor demand or paid resale evidence.

Both collection formats have local tests for phase locks, bidding, pricing and minting. In a disposable Base Sepolia simulation the free-list flow reached mint with a zero NFT price on desktop and a 0.001 test ETH NFT price at an iPhone 14 Pro Max viewport. The checks included a nonmember, a restored individual proof and a consumed wallet allowance. These outcomes still need hosted wallet receipts.

## Hosting and contract routing

On December 3, Vercel built commit `3791d011` from Git for the release branch. The first preview served the prototype. After selecting the replacement addresses for this branch's preview environment only, deployment `dpl_EpGGs49AohtceDV98AyW5Z5vU6A4` reached READY. Its served browser configuration selected Core `0xc4b756b6e3714e4bab6e7dd4965400f390403cd2` and paired NFT `0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c` on 84532 with no prototype project token. The production domain continued to serve the prototype. Requests to the preview's registration catalog and scoped indexer status returned HTTP 404. Completing those two hosted reads and a new wallet publication remains necessary for public discovery. [Preview deployment](https://vercel.com/maysonkiller-be9112b5/artsoul/EpGGs49AohtceDV98AyW5Z5vU6A4)

At 00:55 UTC on December 3, preview `7df7619b` passed three of the five hosted checks: browser configuration, scoped artwork and the journey from gallery to artwork. The production domain passed zero against the replacement pair at 00:47 UTC. The preview served a verified registration and primary mint, and reported partial provenance. Its worker status returned 503 because no fresh joint observation existed. A guest in Chromium at an iPhone 14 Pro Max viewport followed work 1 from the gallery, opened artwork details with a centered tap and checked the primary sale of 0.001 test ETH, token 1 and both explorer links. This receipt view has no media URL. The page reported current ownership as pending. [Preview artwork 1](https://artsoul-63hmo985q-maysonkiller-be9112b5.vercel.app/artwork/1?core_address=0xc4b756b6e3714e4bab6e7dd4965400f390403cd2&nft_address=0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c)

For complete provenance, reuse the existing ordinary sale and transfer readers. The legacy lifecycle reader expects different Core events. Capture the ordinary opening, bid and extension, close, default and listing changes from a verified origin. Keep original event signatures and positions, verify moderation and demonstrate the current owner after a subsequent transfer before enabling complete history for this pair.

At 13:00 UTC, the apex domain resolved in Vercel to the ready production deployment `dpl_4NCN8RjfEqxmf4XBfyZ6GjrMyJdn`, commit `0b2d55d530ac7a730ecd069bbda41946862af7a6`, in `dub1` (Dublin). The unscoped public indexer reported Base Sepolia healthy and Ethereum Sepolia stopped by design. The issuer-specific response did not identify a live worker for the new Core. A healthy response for the existing chain cannot establish that the replacement pair is being indexed.

A read-only inspection on the indexer host found checkout `5529973e41b29ca6ed62662c2e8fae17242bda2f` on `main`. PM2 listed the existing `artsoul-base-sepolia` process online for 17 days, with zero restarts over its current run, and `artsoul-eth-sepolia` stopped. No additional issuer worker was listed in PM2. The website and the worker are deployed separately.

On December 3 the hosted private registration store retained work 1 and its two checked blocks. A separate read matched the signed metadata bytes, the existing sale and the next registration block, 63,521,082. This bounded import provides historical data for the gallery. Fresh works still depend on continuous intake.

The [ordinary testnet workers](ORDINARY_TESTNET_WORKERS.md) can rehearse registrations and NFT history in an isolated private store. The optional public status bridge compares both worker observations with both current private cursors. The release check requires the matching Base Sepolia finalized watermark and a retained Core event. Publishing live status requires the migration in the selected store, the host's scheduled PM2 check and the preview's server-side flag.

| Base Sepolia use | Core | NFT |
| --- | --- | --- |
| Served upload configuration | `0x43368f7E2d5f11f4B7E11928D66d3f4A5a4E4ceF` | `0xf061f70503c37Cf2196A28F4785E524D0Fb32538` |
| Finalized ordinary-auction rehearsal | `0xc4b756b6e3714e4bab6e7dd4965400f390403cd2` | `0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c` |

Rerun the release check from the checkout for the release being assessed. Supplying an HTTPS origin tests a preview. Omitting it tests the public domain.

```sh
node scripts/check-public-pilot-routing.mjs --discovery
```

The four original checks inspect the served browser contract configuration, current issuer checkpoint, known paid artwork and its public provenance. A read-only registration view can work before any wallet writes switch.

The optional fifth check follows the gallery's default, unfiltered “All” view. It checks the served gallery entry and reads the `receipt_catalog` field of the ordinary 200-row response. This identifies the issuing pair for the separate **Base Sepolia registrations** list. The gallery loads its visible records through `/api/public/artworks?view=registration_receipts`. The check uses the website's list reader and link builder, opens the first visible work with both contract addresses in its URL, and compares its public detail receipt with the listed creator, transaction, log position and mint information. Historical cards can keep the same numeric artwork IDs.

At 22:26 UTC on December 2 the production domain matched zero of the five checks. Its served gallery entry did not include the registration view. Its public issuer status, scoped artwork and provenance also failed to match the reviewed pair, and its published configuration differed from the candidate. A successful discovery check alone establishes that a visitor can read a registration. Signing a transaction and confirming complete ownership history have their own acceptance checks.

Deploy the issuer-aware website and API together on a preview. Configure continuous indexing for the accepted pair with its own checkpoint and verify it advances on the hosted worker. Preserve historical rows, URLs, pending withdrawals and the existing worker while validating the new route. Exercise wallet writes, collections and media in that preview. After production promotion, rerun the public check and verify the same journeys from the public origin before announcing them. [Worker monitoring](A9_INFRA_COST_MONITORING.md) · [Participant guide](../testnet/TESTER_GUIDE.md)
