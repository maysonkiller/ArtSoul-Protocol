# Ordinary auction testnet workers

The [PM2 profile](../../scripts/ordinary-indexer/ecosystem.config.cjs) runs the existing [finalized-history worker](../../scripts/sync-ordinary-history.mjs) in two modes on Base Sepolia (84532). It watches the [reviewed Core and NFT](../testnet/ordinary-auction-1-settlement.json) and uses the public Base and PublicNode RPC endpoints. Both processes are read-only on the blockchain. They only write evidence and checkpoints to the selected private test database.

| PM2 process | First retained block | Records |
| --- | ---: | --- |
| `artsoul-ordinary-registrations` | 63,521,080 | Registered artwork, creator, metadata and the contiguous registration range |
| `artsoul-ordinary-nfts` | 64,039,544 | NFT mints and transfers, settlements, proceeds, Core resales and the contiguous NFT range |

These are the existing rehearsal origins. A fresh store starts at the same reviewed predecessor hashes. After a restart each process reads its own last commit and checks that its predecessor, issuing contracts and evidence agree. The two test workers use distinct names and do not write to the prototype's public checkpoint. Bids, unclosed auctions and deposit refunds require their own event coverage before the public site can claim to display them.

## Provision the rehearsal store

1. Use the reviewed release directory on the test host with its locked dependencies installed. Keep the currently running prototype release in place. The existing host had Node 22.23.4 and PM2 7.0.1 on December 2.
2. Select the destination for continuous intake. The founder selected the private ArtSoul Supabase schema for the bounded rehearsal import. The same private tables can serve the worker and the website's service-only projection when continuous intake is enabled. A separate database is also suitable for a rehearsal and needs its own read path if it is to serve the website. Install indexer migrations 018, 020, 022, 023, 024 and 025 in the selected store. Its worker login needs full visibility of the private ordinary evidence tables and permission to append rows. Both streams lock the issuer row with `SELECT ... FOR UPDATE`, which also requires `UPDATE` privilege on at least one issuer column. Keep the existing append-only trigger on the issuer table. Validate locking under the service login in a transaction that rolls back before enabling continuous intake. A read-only password, a Supabase browser credential or a role filtered by row-level security cannot run this worker. The preview uses a read-only transaction with row security disabled to detect insufficient visibility. Keep these tables closed to browser roles.
3. Use the host's secret installation mechanism to put a single PostgreSQL connection URI for that store in `/etc/artsoul/ordinary-base-sepolia/database-url`, readable only by the service account. Specify its database name and `sslmode=verify-full`. Install the database CA or provide its trusted CA file when needed. The protected file takes precedence over inherited database variables. Avoid entering the URI in shell history or placing it in the PM2 configuration.

On December 2 the existing process and its two operational environment files had the prototype database and Base RPC settings. They had none of the dedicated ordinary database URL, two ordinary RPC variables or ordinary range size. The dedicated database file was absent. The PM2 profile supplies both public RPCs and both pacing settings. It never falls back to the prototype database or its RPC credentials.

## Read-only preflight

From the reviewed release directory, run the following with the service account.

```sh
node scripts/ordinary-indexer/check.cjs --status
node scripts/ordinary-indexer/check.cjs --preview-next
```

Status compares each private cursor with the finalized headers returned by both nodes. An empty store reports `uninitialized`, a historical cursor reports `behind` and includes `blocksBehind`. Preview reads the next bounded interval from each stream and rechecks the stored checkpoint without saving anything. The outputs identify the issuer, stream, block and observation time. Resolve database permission, issuer, origin or provider disagreements before starting continuous writes.

## Start, observe and stop

```sh
pm2 start scripts/ordinary-indexer/ecosystem.config.cjs
pm2 logs artsoul-ordinary-registrations --out --lines 2 --nostream --raw
pm2 logs artsoul-ordinary-nfts --out --lines 2 --nostream --raw
node scripts/ordinary-indexer/check.cjs --ready
```

Each stream uses one database connection, batches at most 200 blocks, spaces its requests to each RPC and waits ten seconds between catch-up batches. Once caught up, it checks once per minute. Documented HTTP throttling honors Retry-After. Temporary transport failures back off. An invalid origin, a missing credential or contradictory evidence stops that process with exit 78. PM2 leaves it stopped for inspection. Regular process crashes can restart and resume at the last committed range.

Readiness requires a caught-up cursor and a successful observation made in the preceding 120 seconds by the PID currently running that stream. Its hash and height must agree with the database read. A new process, a stale log or an old success from a reused name cannot pass the check. The command exits unsuccessfully until both streams meet these conditions. PM2's restart, stop and single-process selection apply only to the named configuration. [PM2 configuration](https://pm2.keymetrics.io/docs/usage/application-declaration/) · [PM2 restart policies](https://pm2.keymetrics.io/docs/usage/restart-strategies/)

```sh
pm2 restart scripts/ordinary-indexer/ecosystem.config.cjs --only artsoul-ordinary-registrations
pm2 restart scripts/ordinary-indexer/ecosystem.config.cjs --only artsoul-ordinary-nfts
pm2 stop scripts/ordinary-indexer/ecosystem.config.cjs
```

Stopping both processes preserves all committed evidence. A subsequent start resumes both original cursors. Persist the intended PM2 startup list only after checking that its other services are in their expected state.

## Publish the worker observation to the test website

The guest showcase on `local/artist-candidate` and its corrected candidate on `codex/local-guest-verification` need a dedicated database. The shared rehearsal schema serves a different release. In Vercel, assign overrides to **Preview** and select the exact branch being deployed for every setting below. Check the branch and target in the settings metadata before rebuilding.

- Set `ARTSOUL_BROWSER_ISSUER=ordinary`, both reviewed Base Sepolia address pins, and `ARTSOUL_ORDINARY_RECEIPTS_ENABLED=true` and `ARTSOUL_ORDINARY_STATUS_ENABLED=true`.
- Set `ARTSOUL_GUEST_SUPABASE_PROJECT_REF` to the dedicated project's ref. Point both `SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_URL` at its API origin. The guest branch build checks these settings before emitting the browser configuration.
- Override `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_ANON_KEY` with that project's own credentials in Vercel. If an alias such as `NEXT_PUBLIC_SUPABASE_ANON_KEY` or `SUPABASE_SERVICE_KEY` is configured, scope it to the same project and branch. Check the assignments by name only. The build compares origins and cannot establish the provenance of a secret.
- Verify the five checks with `node scripts/check-public-pilot-routing.mjs https://YOUR-PREVIEW-HOST --discovery` and confirm Share opens the qualified work in a clean browser.

The host and the preview's server-side Supabase reader must use the same test database. Install the [worker status migration](../../sql/migrations/20261203000100_ordinary_worker_status.sql) there after the ordinary indexer migrations above. The dedicated host login needs SELECT, INSERT and UPDATE on the single private observation table, with access to its row under RLS. The API service role can only SELECT the projected view. Keep the PostgreSQL credential on the worker.

Run the following once from the deployed release as the account that owns both PM2 processes. A ready sample records the older of their two actual observation times. An unsuccessful check records unavailability whenever the database is reachable. The previous good result expires after 120 seconds even if the host becomes unreachable.

```sh
node scripts/ordinary-indexer/check.cjs --publish-ready
```

Schedule that command once a minute through the host's scheduler, with the same working directory, PATH, user and PM2_HOME as the one-off check. On a host using cron, set those values in the service user's crontab. Replace `/absolute/release` with the directory from `pwd -P` in the reviewed release. Use `flock` to skip an overlapping check.

```cron
* * * * * cd /absolute/release && flock -n "$HOME/.artsoul-ordinary-status.lock" node scripts/ordinary-indexer/check.cjs --publish-ready
```

Set `ARTSOUL_ORDINARY_STATUS_ENABLED=true` on the **test website server** and deploy that build. An unauthenticated GET to `/api/public/indexer-status?chain_id=84532&core_address=0xc4b756b6e3714e4bab6e7dd4965400f390403cd2` returns the finalized block, hash, both covered heights and the latest retained Core log. Each successful response requires two matching live observations, the latest registration and NFT ranges in the same SQL snapshot, and a fresh sample. A moved cursor, incomplete coverage or aged sample yields HTTP 503. During catch-up or a restart this is expected. Errors include no database credentials, host process details or event payloads. Removing the schedule and disabling the website flag stops publication while preserving checkpoint history. [Website and contract checks](OPEN_TESTNET_CAPABILITIES.md)

### Additional receipts for the guest demonstration

The optional `ARTSOUL_ORDINARY_AUCTION_RECEIPTS_ENABLED=true` setting adds the signed opening and close to the receipt timeline of the reviewed paid auction. Use it with `ARTSOUL_ORDINARY_RECEIPTS_ENABLED=true` on an isolated guest deployment. Its migration, `sql/migrations/20261203000200_ordinary_auction_receipts.sql`, requires the public receipt migration. It grants the server SELECT on an issuer- and moderation-filtered view while the new evidence table remains private.

Run `node scripts/index-rehearsal-auction-events.mjs --read-only` with both ordinary RPC URLs configured. For an explicitly selected dedicated database with the reviewed sale already present, `--persist` verifies the same receipts before appending. A repeat with identical evidence returns `inserted:false`. The two additional receipts provide the opening and closing times without certifying complete history or worker health.
