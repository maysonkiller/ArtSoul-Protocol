# Public testnet release operations

**December 2 release decision — HOLD.** Use the [current public entry criteria](../CONTROLLED_BETA_ENTRY.md#open-public-testnet-entry). Release acceptance is independent of recruitment. There is no required private cohort or pilot duration.

## Before inviting anyone

For the replacement preview, build with `ARTSOUL_BROWSER_ISSUER=ordinary` and set `ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA` and `ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA` to the [verified pair](../../runbooks/OPEN_TESTNET_CAPABILITIES.md#hosting-and-contract-routing) for that environment. Keep the same issuer in the publication API at runtime. The build rejects a mismatched pair and disables the old project token on the replacement network. Without the build selection, the site serves its current prototype configuration. Verify that media preparation, submission, recovery and the issuer-specific public API work from the built site before testing a new publication.

Run `node scripts/check-public-pilot-routing.mjs` from the release checkout. To inspect a preview, pass its HTTPS origin as the sole argument. The command reads the upload page's published configuration, the selected Core's indexer checkpoint, artwork 1 and its public provenance. It compares the registration and mint with the [rehearsal record](../ordinary-auction-1-settlement.json). Exit code 1 means at least one observation failed. A match covers these four reads only. Verify a fresh work from an ordinary account, the wallet review, historical withdrawals and worker restart separately. Team members may run these checks through ordinary user accounts.

On December 2 at 10:38 UTC, the apex upload configuration still selected the prototype, and the public indexer reported that Core as healthy. The replacement-specific card and timeline did not return the signed work 1 evidence. All four checks held the replacement pilot. Separately, two Base Sepolia providers verified the final sale on the replacement Core in block 64,039,544, with token 1 and a price of 0.001 test ETH. [Public configuration](https://artsoulprotocol.com/contracts-config.js) · [Sale receipt](https://sepolia.basescan.org/tx/0x07cd8c340164096abdf14f3762e0835254023b794ed7e5e2adfd567cf9864dfa)

**Remaining handoffs for this release**

In the local rehearsal the browser client registered a work, opened the first auction, placed a bid, closed the auction and settled against the payout Core. Tests exercised both a zero and a positive remaining payment, a single withdrawal and an expired settlement. An incorrect issuer or changed payment stopped the request before submission. The operator still needs a fresh work on the hosted release. [Publication test](../../../test/TreasuryBoundOrdinaryArt.test.cjs) · [Collector and withdrawal test](../../../test/OrdinaryArtAuctions.test.cjs)

| Who | Action and acceptance evidence |
| --- | --- |
| Database and indexer operator | Check migrations 022 and 025 and the two reviewed registration imports against the hosted database. Read back work 1 and its checkpoint. Separately enable continuous intake for the release environment, verify a fresh work, restart the worker and confirm its public history once. [Registration and restart procedure](../ORDINARY_MARKET_REHEARSAL_2026-11-25.md#private-indexer-replay-of-the-signed-registration) |
| Website operator | On the release preview, compare the wallet target, public card and provenance for a new work with its signed receipt. Also open the earlier issuer with the same numeric work ID. Check recovery and withdrawal access on the original contract before changing the default on the site. |
| Artist and collector | Use the normal website on desktop and a physical mobile wallet. Publish an original test work, follow its issued link, review the bid amount and deposit, and return after the actual close for settlement. Record any missing wallet prompt or changed amount. The operator can reuse the November 28 [auction close](https://sepolia.basescan.org/tx/0x8eb7f91eab8c04de95ab0fb77cacf6ebfd53992cc1a0eae7cf9655360cb9f56f) and [delivered refund](https://sepolia.basescan.org/tx/0x3d29f64d08d18a541a0d1d50b294f3a769165758c35f17735e3587121684dd70) for the corresponding contract checks. |

1. **Bind the release to the issuer.** Record the accepted commit, green checks and exact deployment serving the apex. Compare the website configuration, wallet transaction recipient and indexer scope with the reviewed Base Sepolia Core and paired NFT. Verify reciprocal binding and a finalized publish-to-index smoke. An artwork number can exist under multiple issuers. Qualify every work, auction, token and receipt by chain and pair. [Published configuration](https://artsoulprotocol.com/contracts-config.js) | [Public indexer status](https://artsoulprotocol.com/api/public/indexer-status)
2. **Resolve the public routing blocker.** The supplied configuration selects catalog Core `0x43368f7E2d5f11f4B7E11928D66d3f4A5a4E4ceF` and NFT `0xf061f70503c37Cf2196A28F4785E524D0Fb32538`. The register identifies the separate rehearsal payout Core `0xC4b756B6E3714E4BaB6E7dd4965400F390403CD2` and NFT `0x810DD5459c9cC5d82f13F8D52545a654Ec0bbe4c`. A rehearsal receipt or a private indexer replay proves only its own scope. Hold the public release until there is matching public routing, wallet and indexer evidence for the accepted pair. Keep historical records readable. [Snapshot configuration](../../../contracts-config.js) | [Rehearsal register](../ORDINARY_MARKET_REHEARSAL_2026-11-25.md#participant-pilot-before-mainnet)
3. **Review the operating evidence.** Complete each December 2 public entry check, check supported desktop and external-mobile wallet paths, moderation and private intake, monitoring and existing cost alerts. Confirm the indexer is healthy at depth 3 with zero unresolved, failed or dead events. Review all issues, record P2 workarounds and require zero open P1s. Carry forward the accepted guide repairs. Record review status and outstanding risks separately. [Incident runbook](../../runbooks/B3_INCIDENT_RESPONSE.md)
4. **Exercise collection publishing.** For each advertised format, use a fresh author’s collection and a separate buyer on the normal site. Verify the resulting contract, mint or auction receipt, displayed price, ownership and recovery after refresh. A saved browser draft demonstrates draft persistence only.
5. **Publish the release status first.** Record the accepted build, network, public issuer addresses, supported actions, monitor health, UTC decision time, owner and help contact. Verify the status from a signed-out desktop and a mobile device. Only then release the [public invitation](invitations.md). Anyone can enter from the guide and pick a path.
6. **Watch the live release.** Compare newly issued work links and public histories with signed receipts. Monitor refund/withdrawal errors, issue intake and support. If an unsafe discrepancy appears, update the public status to identify affected actions, preserve existing users’ recovery instructions, and pause recruitment. Resume after repair, reconciliation and a passing retest.

## After opening

Track which journeys independent visitors complete or abandon, which require support and which people return voluntarily. Use dated aggregates with known denominators and separate team rehearsals. Record each actual auction deadline and participant return on its own schedule. Start mainnet preparation in parallel under its own custody and audit requirements. [Feedback and research](feedback.md#independent-artist-and-collector-research)

## Earlier proposed rehearsal schedule

The November plan below preserves the expected observations and timing examples. The daily assignments and staffing assumptions were superseded December 2 and do not control public entry.

<details>
<summary>November rehearsal schedule</summary>

## Daily journey matrix

Use the deadlines in the accepted auction and the wallet-confirmed network. Day numbers are relative. If an auction extends or support coverage ends, move the dependent session and mark it pending. No transaction should be repeated to fill a day in the matrix.

| Day | Participant and action | Evidence and handoff |
| --- | --- | --- |
| 1 | New mobile visitor tries **Start** or **Skip**, opens the guide later from **How it works**, filters the gallery and creates a test profile. A second visitor tries the other welcome choice. | Record device/browser, first point of friction and sign-in outcome. Dismiss, reload and resume. Check that a guest can browse without a wallet prompt or a jump. |
| 2 | Artist registers one original using **Publish Artwork** and opens the assigned 24-hour auction. Collector A bids, then B places a valid competing bid after A confirms. | Save registration, auction and bid hashes, work link, auction ID, actual end in UTC, displayed deposits and the current leader. Arrange a staffed return near close with the collector who is no longer leading. |
| 3 | The outbid collector places the assigned late bid. Observe the extension. After the updated end, close once and let the winner settle within the actual payment window. Operator checks the losing deposit. | Capture old/new deadlines, independent outbid notification, close and settlement receipts, mint/token ID, floor and owner. Trace each losing deposit to delivery or withdrawable credit and, if claimed, one withdrawal. Link UI and finalized records. |
| 4 | Independent author chooses **Design a collection**. Try the first-artwork and edition templates in turn, checking the first configuration before replacing it. Change a phase, review, save and reopen the local draft. | Record proposed supply versus phase totals, browser and saved/reloaded values for each design. Every result is draft only. A collection payment, deployed mint or unexpected wallet prompt stops this path. |
| 5 | The settled owner lists and a different assigned wallet buys. If separately assigned, record a wallet-to-wallet transfer to a dedicated test address. Reopen on a second device. Try iPhone media with an explicit gesture, Classic and Future, reduced motion, wallet switching and an interrupted return. Decline a network switch and check that nothing was submitted. | Match paid resale and NFT delivery separately from the gift. Verify Creator and First Collector persist and Owner follows the latest transfer. Capture floor, public hashes, device/browser, palette and recovery outcome. Leave unavailable cases open. |
| 6 | Operator triages reports with testers and reruns affected steps on the exact corrected candidate. If scoped and staffed, use a separate assigned round for default, runner-up eligibility, recovery and once-only refund. Keep the successful primary round intact. | Link defect, affected device/build/pair, fix and retest. Schedule real deadlines even if they run beyond the week. Mark missing controls blocked and unobserved branches pending. Keep testers on the normal site. |
| 7 | Operator and participants reconcile website, indexed events and finalized receipts. Close the feedback loop and review the evidence below with the owner. | Record completed, blocked and unobserved journeys by role. Owner chooses hold, extend, retest or submit the candidate for separate release review. A completed week confers no mainnet authorization. |

[Role walkthroughs and controls](journeys.md) | [Protocol participant rehearsal](../ORDINARY_MARKET_REHEARSAL_2026-11-25.md#participant-pilot-before-mainnet)

## Support coverage

- **Before each staffed block**, the operator confirms the private invitation channel, mailbox, moderation queue, issue intake, gallery and indexer, then identifies who can pause. Give testers the UTC closing time and next monitored block.
- **During the block**, keep the private channel monitored through scheduled wallet returns, auction close and settlement. Acknowledge safety, access and payment reports first. A P1 or loss of coverage pauses the window. Tell participants to stop, retain receipts and await a private resume notice.
- **At handoff or close**, log the UTC time, case references, pending receipts, deadlines and next assignee. If nobody takes over, pause active testing. The founder or designated operator records the resume decision after reconciliation. Coverage applies only to the announced staffed hours. [Feedback and triage](feedback.md) | [Founder support procedure](../../runbooks/B3_INCIDENT_RESPONSE.md#solo-founder-support-and-incident-ownership)

## Final evidence checklist

- [ ] Retain the decision, staffing blocks, attendance by role, build/deployment, chain, Core and paired NFT. Record which wallet/device combinations and guide paths were actually observed.
- [ ] For each accepted on-chain step, reconcile a finalized hash, block, emitter, work/auction/token ID and website timeline with the same issuer. Check auction extension, remaining payment, mint, floor, refunds/credits, resale and transfer independently. Record original receipts if a later step is blocked.
- [ ] Keep the collection evidence in a separate draft row with template, browser, allocation review and restored values. Record **no transaction**. Record recovery, accessibility and media observations with device, palette and expected/actual behavior.
- [ ] Count assigned, completed and blocked journeys by role. Link sanitized case IDs, confirmed priorities, workarounds, retest evidence, open P1s and unresolved dependencies. Store private contact details outside the report.
- [ ] Record what the owner accepted, outstanding financial-contract independent review, who owns each gap and the next review condition. A replacement pair needs fresh end-to-end testnet evidence. Record any decision to extend or hold with its UTC timestamp. [Release sequence](../../canon/CHANGELOG_2026-11-25_RELEASE_SEQUENCE.md)

</details>
