# Report a testnet observation

Send ordinary questions through [Help and contact](https://artsoulprotocol.com/docs-protocol#support). For a reproducible defect, submit a redacted [bug report](https://github.com/maysonkiller/ArtSoul-Protocol/issues/new?template=controlled-beta-bug.yml) or send the [fallback template](../BUG_REPORT_TEMPLATE.md) to support. You can report an issue as a guest.

## Copyable feedback slip

```text
What you were trying to do:
UTC time and public page URL (strip private query parameters):
Build or deployment reference, if known:
Device model, OS/version, browser/version, wallet app/version or guest:
Theme, reduced motion, viewport or orientation if relevant:
Expected chain ID / wallet-confirmed chain ID:
Approved public Core + paired NFT issuer / observed recipient or emitter:
Work link / artwork ID / auction ID / token ID if applicable:
Starting state (fresh visit, skipped, resumed, connected, account changed):
Exact step and visible control:
1. Starting from this page, I ...
2. I selected ...
3. After returning or refreshing, I ...
Expected result:
Actual result / exact visible error:
Frequency (e.g. 2 of 2), impact, safe recovery tried:
Public transaction hash(es) and status / finalized block if applicable:
Optional redacted screenshot, timeline or error excerpt:
Suggested P1/P2/P3 and private case reference if one exists:
```

For an unsigned task, write “guest” or “local draft” and “no transaction” in the chain/issuer/hash fields as applicable. A declined prompt can have a chain and intended recipient but no hash. For a pending transaction, mark it pending and add the finalized result later. If the build or issuer is unknown, say “unknown” and ask the operator to fill it in. A fictional draft report reads “In Review, I saved my draft in this browser, reloaded, and used Load saved draft. I expected my edited supply of 12 and saw 10. Two of two attempts, no transaction.”

## Triage and pause

| Priority | What qualifies | First response |
| --- | --- | --- |
| P1 | A write is offered or submitted on the wrong chain, to the wrong issuer or recipient, or for the wrong amount. Unauthorized request, unsafe retry, broken supported core journey, stuck test funds, wrong owner, missing or duplicate payment/refund, or incorrect economic display. Suspected exposure also triggers a pause. | Tester declines or stops. Operator pauses invitations and active testing, records UTC time, build, scope and private case ID, and updates the public status and advises affected reporters privately. Keep evidence and hold while any P1 is open. |
| P2 | An important defect with a demonstrated safe workaround, such as a stale view that recovers after refresh and agrees with the receipt. | Assign an owner, record the workaround and retest on the affected build/device before reopening the affected journey. Escalate on any uncertainty about funds, ownership or safe retry. |
| P3 | Nonblocking copy, spacing or discoverability issue. | Record the exact control, expected wording or action, and device. Group for review. Separate requests to change protocol rules from defects. |

Private security, privacy, copyright and credential reports go to the operator, never to a public issue or community thread. Use **Report** on affected artwork for a complaint, or the published contact if the form is unavailable. Redact private keys, seed phrases, signatures, wallet sessions, account identifiers, RPC keys and private URLs from evidence. Preserve only the case reference in the operating record. [Help and contact](https://artsoulprotocol.com/docs-protocol#support) | [Published security contact](https://artsoulprotocol.com/.well-known/security.txt) | [Security mailbox](mailto:artsoulprotocol@gmail.com?subject=Security%20report)

The operator checks the expected build and pair first, then compares the receipt with the indexer and the same screen. Record whether the cause is a wallet limitation, network incident, product defect or change request. Assign a retest owner and update the reporter in the original channel. A monitor outage, unsafe indexer state or unavailable incident response also pauses the affected journey. Resume requires a recorded owner/operator decision, working coverage, reconciled receipts, a passing retest of the affected journey, and zero open P1s. Replacing a contract requires fresh end-to-end evidence on the new pair. [Beta triage](../../runbooks/B4_BETA_DEFECT_TRIAGE.md) | [Pause conditions](../CONTROLLED_BETA_ENTRY.md#7-pause-conditions)

## Independent artist and collector research

Interviews can begin before the public testnet opens. Ask about the person's last attempt to sell or collect a work before showing ArtSoul. Keep responses and contact details in the private research record. Use a case ID in aggregate reporting.

| Ask or record | Capture privately |
| --- | --- |
| What happened the last time you tried to sell or buy a work? | Approximate date, channel, steps, outcome, and any time or money lost. Record the participant's description of what worked as well. |
| What would make you use the same channel again or try another? | Current alternative, concrete switching condition, reasons to decline, and whether an existing relationship or potential reward influenced the answer. |
| What, if anything, would you like to do next? | Role, specific action, work or auction if chosen, timing or conditions, and permission for follow-up. Record interest, a commitment, and a completed action as distinct outcomes. |
| How may we use your response? | Record permission separately for follow-up, anonymous quotation, named attribution and reference contact. Apply only the uses the participant agreed to. |

Report independent public visitors separately from people approached for research. For each dated period, count observable starts, completions, requests for help and voluntary returns per role. Report visits or impressions separately from identifiable participants. For direct outreach, count organizations separately from people and record invitations, interviews, commitments, attendance and completions. Report each numerator with its eligible denominator, including declines and drop-offs. Flag dual-role participants when reporting a combined headcount. Exclude founder and team runs from independent counts. Report required retests separately from voluntary returns, and identify any incentives. Connect a completed testnet journey to its dated observation or receipt privately. A mainnet purchase needs separate evidence.
