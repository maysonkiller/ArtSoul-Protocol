# Prepare and compare Genesis media offline

Use this tool to hand a reviewer one reproducible manifest of the selected Genesis serials. It reads the exact local metadata, poster and animation for each serial through the Genesis media preflight. A second serial claiming different bytes for the same IPFS resource stops preparation. The manifest records the candidate directory, serial, category, display name, resource URIs, byte counts and SHA-256 hashes in numeric serial order.

## Try the sample

Run these commands from the repository root with Node. The fixture contains a one-pixel poster, a two-frame GIF and two synthetic metadata files. The selection and the resulting manifest are labeled `sample-only`.

```sh
node scripts/prepare-genesis-media-manifest.mjs prepare test/fixtures/genesis-media-sample-only/selection.json
node scripts/prepare-genesis-media-manifest.mjs review test/fixtures/genesis-media-sample-only/selection.json 05f51c9f585ec5407af5734d443c6cbc585f3f341bcf954c4207ce5cfafd4068
```

The second command should report `sample-only`, two serials and the same digest. The digest includes the final LF in the UTF-8 manifest.

## Assemble an owner candidate

1. Use the owner's private artwork sources and generator to select the poster and motion export for each intended serial. Review the actual pixels, loop or playback and the public title, description and traits. Retain the exact export bytes.
2. Obtain the candidate immutable media URIs. Put each complete UTF-8 metadata JSON under `metadata/<decimal serial>` beside the selection file. For the founder this filename is `metadata/0`. Keep the exact JSON bytes including whitespace. It must contain a nonblank `name` and both `image` and `animation_url`. A single animated image can supply both fields.
3. Supply the candidate metadata directory root from the intended IPFS import. The contract appends the unpadded decimal serial directly to `ipfs://<CID>/`. Its constructor accepts a lowercase CIDv1 DAG-PB SHA2-256 directory. Adding or changing files changes that root. A selection can review a subset of the directory. Retain the complete intended directory and the import settings for an independent reconstruction.
4. Copy the selection structure from the sample into a private local folder. Set `purpose` to `candidate`, supply the owner’s `metadataPrefix` and list the selected `tokens`. Each entry has an integer `tokenId`, its planned `category`, and `imageFile` and `animationFile` paths relative to that folder. Use regular files and slash-separated paths. Keep this copy stable while reading it. Private recipients, decision packets and wallet details belong in the separate grant review. [Sample selection](../../test/fixtures/genesis-media-sample-only/selection.json)

| Serial | Category used by the grant contract |
| --- | --- |
| 0 | Founder |
| 1–200 | Team |
| 201–9999 | MainnetActivity or Community |

The two public categories share the last range. A MainnetActivity decision later needs evidence of Base mainnet activity. The selection records a category for media review only. Grant transaction sizing and award cadence have their own controls. [Genesis contract and grant plan](../canon/CONTRACT_REWORK_PLAN.md#separate-genesis-grant-pilot)

The checker accepts SHA2-256 DAG-PB media references (CIDv0 or lower-case base32 CIDv1) and direct raw SHA2-256 CIDv1 files. For a raw CID it compares the embedded digest with the local file. For a UnixFS file or directory path it records the file digest and checks consistency across all selected serials. Correspondence with that DAG requires the independently reconstructed import or a later published-byte comparison. A file SHA-256 alone cannot establish a UnixFS directory CID.

## Review the working files

From a byte-preserving shell such as Bash or cmd.exe, capture the first command's UTF-8 output to a **new** private file. Run the second command on the reviewer’s copy using the SHA-256 retained independently for that manifest.

```sh
node scripts/prepare-genesis-media-manifest.mjs prepare "../private/genesis/selection.json" > "../private/genesis-media-manifest.json"
node scripts/prepare-genesis-media-manifest.mjs review "../private/genesis/selection.json" "<retained-manifest-sha256>"
```

Use `sha256sum` or PowerShell's `Get-FileHash -Algorithm SHA256` on the retained manifest. Review rebuilds it from the local files. Moving the folder or reordering the selection preserves the result. On a mismatch, prepare to a new file and compare its per-serial entries with the retained copy. A successful comparison establishes byte agreement for the selected files. Durable pinning and physical playback require their own evidence.

## Handoff to grant and profile reviewers

Keep the candidate manifest, its digest and the exact media bytes together. After the Core stability window and separate D5 authorization, the existing workflow covers private eligibility decisions, independently reviewed Safe custody, the dedicated Base issuer and the finalized receipt. Its published and issued checks compare the selected serial's actual token URI and media with the retained files. [Grant document review](GENESIS_GRANT_DOCUMENT_REVIEW.md) · [Issued-media checker](../../scripts/check-genesis-metadata.mjs)

For profile integration the operator needs the designated Base mainnet chain, Genesis address, initialized runtime hash, grant Safe and founder binding, plus a finalized grant for the recipient in the durable register and a caught-up indexer. The existing profile lookup reads the confirmed serial. Wallet frames additionally match the exact chain, collection and token ID. A Team-designated artist frame is a separate visual designation. Metadata names, sample serials and artwork possession supply no grant or identity check. [Profile reader](../../src/api/profile-genesis.js) · [Frame boundaries](../canon/16_VISUAL_STATUS_AND_THEME_CANON.md#artwork-frames-and-the-official-mark)
