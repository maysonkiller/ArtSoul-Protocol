# Ordinary auction testnet workers

The [PM2 profile](../../scripts/ordinary-indexer/ecosystem.config.cjs) follows the [reviewed contracts](../testnet/ordinary-auction-1-settlement.json) on Base Sepolia (84532). Both streams follow the same independently validated finalized head from the Base public RPC and PublicNode. Both [workers](../../scripts/sync-ordinary-history.mjs) read finalized chain data and append evidence to the private ArtSoul Supabase schema.

| PM2 process | First retained block | Records |
| --- | ---: | --- |
| `artsoul-ordinary-registrations` | 63,521,080 | Registered artwork, creator, metadata and the contiguous registration range |
| `artsoul-ordinary-nfts` | 64,039,544 | NFT mints and transfers, settlements, proceeds, Core resales and the contiguous NFT range |

These are the existing rehearsal origins. A fresh store starts at the same reviewed predecessor hashes. After a restart each process reads its own last commit and checks that its predecessor, issuing contracts and evidence agree. The two test workers use distinct names and do not write to the prototype's public checkpoint. Bids, unclosed auctions and deposit refunds require their own event coverage before the public site can claim to display them.

## Provision the rehearsal store

1. Use the reviewed release directory on the test host with its locked dependencies installed. Keep the currently running prototype release in place. The existing host had Node 22.23.4 and PM2 7.0.1 on December 2.
2. Use the existing ArtSoul Supabase project and its private issuer-scoped tables. Install indexer migrations 018, 020, 022, 023, 024 and 025, the [worker observation table](../../sql/migrations/20261203000100_ordinary_worker_status.sql) and the [verified empty-registration constraint](../../sql/migrations/20261203000400_verified_empty_registration_ranges.sql). Seed the reviewed registration and NFT origins before using the [scoped login](../../scripts/ordinary-indexer/provision-base-sepolia.sql). It has read and append access for this pair, one column privilege to lock the immutable issuer and permission to update its own observation. RLS stays on for this login. The read-only preflight requires both origins and verifies the issuer addresses and code hashes. Other roles must pass the existing full-visibility check.
3. Use the host's secret installation mechanism to put a single PostgreSQL connection URI for that store in `/etc/artsoul/ordinary-base-sepolia/database-url`, readable only by the service account. Specify its database name and `sslmode=verify-full`. Install the database CA or provide its trusted CA file when needed. The protected file takes precedence over inherited database variables. Avoid entering the URI in shell history or placing it in the PM2 configuration.

On December 3 the existing host gained a dedicated OS account, PM2 home, release directory and database login. The login uses a verified direct TLS connection and has no rights on unrelated application tables. The host retained the prototype release and its PM2 service.

## Read-only preflight

From the reviewed release directory, run the following with the service account.

```sh
node scripts/ordinary-indexer/check.cjs --status
node scripts/ordinary-indexer/check.cjs --preview-next
```

Status compares each private cursor with the finalized headers returned by both nodes. An empty store reports `uninitialized`, a historical cursor reports `behind` and includes `blocksBehind`. Preview reads the next bounded interval from each stream and rechecks the stored checkpoint without saving anything. The outputs identify the issuer, stream, block and observation time. Resolve database permission, issuer, origin or provider disagreements before starting continuous writes.

## Start, observe and stop

The hosted processes run as `artsoul-ordinary` under the [systemd service](../../scripts/ordinary-indexer/artsoul-ordinary-indexer.service). Its [timer](../../scripts/ordinary-indexer/artsoul-ordinary-checkpoint.timer) calls the [observation service](../../scripts/ordinary-indexer/artsoul-ordinary-checkpoint.service) 35 seconds after each completed check, leaving room before the 120-second freshness expiry. Use `systemctl status artsoul-ordinary-indexer.service artsoul-ordinary-checkpoint.timer` to inspect them. Use the service account and `PM2_HOME=/var/lib/artsoul-ordinary/pm2` for the PM2 commands below. Compare actual Supabase progress with both RPC readings before declaring readiness.

```sh
pm2 start scripts/ordinary-indexer/ecosystem.config.cjs
pm2 logs artsoul-ordinary-registrations --out --lines 2 --nostream --raw
pm2 logs artsoul-ordinary-nfts --out --lines 2 --nostream --raw
node scripts/ordinary-indexer/check.cjs --ready
```

Registrations use up to 1,000 blocks per event scan. Both nodes can prove up to 1,000,000 empty blocks by checking the canonical endpoints, the reviewed immutable Core runtime and matching monotonic work counts before and after the interval. A count increase forces smaller intervals and receipt enumeration. Known receipt heights can suggest splits. The NFT worker enumerates transfer and resale logs even when supply stays constant. Deep historical windows up to 50,000 blocks use Tenderly and PublicNode with an endpoint hash from the main Base RPC. Both archive providers must have finalized that endpoint. Within 10,000 blocks of the end of a proposed wide window, the worker switches to Base and PublicNode for windows of at most 5,000 blocks. Explicit provider size limits reduce the next attempted window from the same cursor. Base public log queries are individually limited to 200 blocks. Both streams pace RPC requests, wait ten seconds between catch-up batches and respect backoff. Once caught up they sample the next UTC minute together.

New health evidence requires both cursors to be caught up and a successful observation made in the preceding 120 seconds by the PID currently running each stream. When a live cursor advances first, the server may retain the previously observed common block until its original expiry. Both append-only ranges must contain its exact hash, both running PIDs must match fresh observations, and two independent RPCs must still confirm that block as finalized. If a worker briefly reads a lower finalized height, an earlier successful observation from that same PID and hash retains its original timestamp. Only a fresh independent two-node verification can accept the hash again. A missing process, fork, error or expired observation removes the status. During a range proof, a well-formed finalized header below the selected endpoint triggers backoff and a retry from the committed cursor. Malformed finalized headers and same-height hash conflicts stop the worker with a fixed diagnostic category. Its hash and height must agree with the database read. A new process, a stale log or an old success from a reused name cannot pass the check. The command exits unsuccessfully until both streams meet these conditions. PM2's restart, stop and single-process selection apply only to the named configuration. [PM2 configuration](https://pm2.keymetrics.io/docs/usage/application-declaration/) · [PM2 restart policies](https://pm2.keymetrics.io/docs/usage/restart-strategies/)

```sh
pm2 restart scripts/ordinary-indexer/ecosystem.config.cjs --only artsoul-ordinary-registrations
pm2 restart scripts/ordinary-indexer/ecosystem.config.cjs --only artsoul-ordinary-nfts
pm2 stop scripts/ordinary-indexer/ecosystem.config.cjs
```

Stopping both processes preserves all committed evidence. A subsequent start resumes both original cursors. Persist the intended PM2 startup list only after checking that its other services are in their expected state.

## Publish the worker observation to the test website

The active catalog may use the existing ArtSoul Supabase project when the website is set to the reviewed Base Sepolia issuer. Its server reads issuer-qualified views. An earlier isolated guest deployment used a separate database. A preview should scope Vercel settings to its exact branch and check their targets before rebuilding.

- For the active catalog set `ARTSOUL_ACTIVE_ORDINARY_CATALOG=true`, `ARTSOUL_BROWSER_ISSUER=ordinary`, both reviewed Base Sepolia address pins, `ARTSOUL_ORDINARY_RECEIPTS_ENABLED=true` and `ARTSOUL_ORDINARY_STATUS_ENABLED=true`.
- Point `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` at the selected project's API origin. The earlier isolated guest branches additionally validate `ARTSOUL_GUEST_SUPABASE_PROJECT_REF` against their dedicated project.
- Override `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_ANON_KEY` with that project's own credentials in Vercel. If an alias such as `NEXT_PUBLIC_SUPABASE_ANON_KEY` or `SUPABASE_SERVICE_KEY` is configured, scope it to the same project and branch. Check the assignments by name only. The build compares origins and cannot establish the provenance of a secret.
- Verify the five checks with `node scripts/check-public-pilot-routing.mjs https://YOUR-PREVIEW-HOST --active-catalog` for the replacement catalog. Earlier previews that discover the replacement registration through an auxiliary list use `--discovery`. Confirm Share opens the qualified work in a clean browser.

The host and the preview's server-side Supabase reader must use the same test database. Install the [worker status migration](../../sql/migrations/20261203000100_ordinary_worker_status.sql) there after the ordinary indexer migrations above. The dedicated host login needs SELECT, INSERT and UPDATE on the single private observation table, with access to its row under RLS. The API service role can only SELECT the projected view. Keep the PostgreSQL credential on the worker.

Run the following once from the deployed release as the account that owns both PM2 processes. A ready sample records the older of their two actual observation times. An unsuccessful check records unavailability whenever the database is reachable. The previous good result expires after 120 seconds even if the host becomes unreachable.

```sh
node scripts/ordinary-indexer/check.cjs --publish-ready
```

The hosted systemd timer schedules that command; for a different scheduler, leave enough room for both RPC checks before the 120-second freshness expiry. Run it with the same working directory, PATH, user and PM2_HOME as the one-off check. On a host using cron, set those values in the service user's crontab. Replace `/absolute/release` with the directory from `pwd -P` in the reviewed release. Use `flock` to skip an overlapping check.

```cron
* * * * * cd /absolute/release && flock -n "$HOME/.artsoul-ordinary-status.lock" node scripts/ordinary-indexer/check.cjs --publish-ready
```

Set `ARTSOUL_ORDINARY_STATUS_ENABLED=true` on the **test website server** and deploy that build. An unauthenticated GET to `/api/public/indexer-status?chain_id=84532&core_address=0xc4b756b6e3714e4bab6e7dd4965400f390403cd2` returns the finalized block, hash, both covered heights and the latest retained Core log. Each successful response identifies the exact jointly confirmed block and original observation time. Both append-only ranges in the same SQL snapshot must contain its height and hash. An incomplete pair, known fork, unhealthy process or expired sample yields HTTP 503. During catch-up or a restart this is expected. Errors include no database credentials, host process details or event payloads. Removing the schedule and disabling the website flag stops publication while preserving checkpoint history. [Website and contract checks](OPEN_TESTNET_CAPABILITIES.md)

### Additional receipts for the guest demonstration

The optional `ARTSOUL_ORDINARY_AUCTION_RECEIPTS_ENABLED=true` setting adds the signed opening and close to the receipt timeline of the reviewed paid auction. Use it with `ARTSOUL_ORDINARY_RECEIPTS_ENABLED=true` on an isolated guest deployment. Its migration, `sql/migrations/20261203000200_ordinary_auction_receipts.sql`, requires the public receipt migration. It grants the server SELECT on an issuer- and moderation-filtered view while the new evidence table remains private.

Run `node scripts/index-rehearsal-auction-events.mjs --read-only` with both ordinary RPC URLs configured. For an explicitly selected dedicated database with the reviewed sale already present, `--persist` verifies the same receipts before appending. A repeat with identical evidence returns `inserted:false`. The two additional receipts provide the opening and closing times without certifying complete history or worker health.
