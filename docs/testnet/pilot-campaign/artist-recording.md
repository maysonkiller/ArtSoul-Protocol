# Artist recording and release handoff

## Acceptance before recording

1. Identify the accepted commit and a guest-accessible preview of that exact commit. Run `node scripts/check-public-pilot-routing.mjs "$PREVIEW_ORIGIN" --discovery` from that checkout. Save the origin, UTC, SHA and all five results. Require a fresh finalized joint registration/NFT checkpoint and complete issuer-specific provenance. A fixture cannot establish either.
2. In a clean desktop session and a physical mobile browser follow Gallery → verified work → Share link → new tab. Paste the link in another clean session. Compare origin, chain, both contracts, registration hash/log, mint and sale against the signed record. Try the earlier work with the same ID and a mismatched pair. A missing index must show unavailability. Check historical credit recovery separately through the account owner's Profile → Activity → Earlier auctions.
3. Select a real work with the artist's permission for the preview, recording and public display. Review the exact image/poster, title, public artist label, qualified URL and registration hash. Enter those five values in approvedShowcase in src/ui/pilot-catalog.js. Check current public moderation and inspect the final pixels for names, private messages, identifiers and notifications. Keep permission and contact records private. The release starts with zero approvals. An index receipt with no approved media cannot fill the showcase.
4. For invitation acceptance, obtain separately authorized evidence of a new ordinary-account publication, its receipt, continuous intake and restart without duplicates. Verify support intake, a pause contact, zero open P1s and no unresolved/failed/dead events. Record the operator's decision before using the draft below.

## One-minute capture

Use the accepted preview, a clean browser profile, a demonstration account and the approved work. Capture the real cursor and real interface at readable scale. No narration. Use on-screen English captions. Optional licensed instrumental audio starts muted and can be enabled by the viewer.

| In | Caption and action | Open screen |
| --- | --- | --- |
| 00:00 | Create a profile. Open Profile → Connect Wallet. Cut to the identified demonstration account, then Edit Profile → public name and short bio → Save Profile. Keep wallet approvals, addresses and notifications out of frame. | /profile |
| 00:17 | Prepare an artwork. Open Create → Choose file, select the approved file, enter its title and description and show Before you publish. End on the review screen. | /upload |
| 00:34 | Find a work. Open Explore → All works, find the approved title and click its image. Show the observed result on the accepted release. | /gallery#all |
| 00:47 | Read and share. Show creator, verified history and first collector. Click Share link and open the same work in a clean tab. End by 01:00. | The exact qualified /artwork/{id}?core_address=…&nft_address=… URL copied from that work. |

After editing, align the chapter seconds in src/ui/artist-guide-clip.js to the final cut. Set artistGuideClip to an object with src (the reviewed same-site video path) and artworkPath (the approved qualified relative URL). Confirm no clip request or control appears before configuration. Check Start, Skip, How it works, chapter seeking, the individual screen links, keyboard focus, Close/Escape, native fullscreen and muted inline playback on the accepted devices.

## Artist invitation · draft for use after acceptance

Subject: Would you try publishing one work on ArtSoul?

Hi [artist name],

I'd like to invite you to try ArtSoul on Base Sepolia with one digital work you have permission to share. The short guide shows how to create a profile, prepare a work and find its public record. You can browse before connecting a wallet.

If you're interested, start here: [accepted public guide URL]. Use a test wallet and test ETH only. I'd especially like to hear which step felt unclear or made you hesitate. You can reply directly to this message.

Zhenya

## Repeat the local acceptance

Use the project CI npm version (11.6.2), install the locked dependencies with npm ci, and supply Playwright and a Chromium executable as in scripts/qa/registration-gallery.cjs. Run from the repository root:

```sh
export ARTSOUL_BROWSER_ISSUER=ordinary
export ARTSOUL_CORE_ADDRESS_BASE_SEPOLIA=0xc4b756b6e3714e4bab6e7dd4965400f390403cd2
export ARTSOUL_NFT_ADDRESS_BASE_SEPOLIA=0x810dd5459c9cc5d82f13f8d52545a654ec0bbe4c
npm run build
node scripts/qa/registration-gallery.cjs dist
node scripts/qa/artist-guide.cjs
node --test test/gallery*.test.* test/{ordinary-public-receipts,public-pilot-routing,pilot-catalog,artwork-sharing,home-showcase,profile-ordinary-credit,first-visit-guide,public-nft-ownership}.test.mjs
```

The gallery browser exercise serves the compiled pages and real route handlers against local fixtures. The guide exercise enables a sample only in its intercepted browser response. Neither exercise supplies release evidence for a deployed worker, a real participant or a production recording.
