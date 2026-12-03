const { spawnSync } = require('node:child_process');
const { apps } = require('./ecosystem.config.cjs');
const issuer = require('../../docs/testnet/ordinary-auction-1-settlement.json');

// Each check uses the same release and read-only database snapshots. Readiness
// also needs a fresh observation produced by the PID that PM2 is running.
function currentObservation(checkpoint, observation, pid, now = Date.now()) {
    const age = now - Date.parse(observation?.observedAt);
    return checkpoint.status === 'caught-up' && Number.isSafeInteger(pid) && pid > 0 && observation?.pid === pid &&
        observation.stream === checkpoint.stream && observation.chainId === checkpoint.chainId &&
        observation.coreAddress === checkpoint.coreAddress && ['committed', 'caught-up'].includes(observation.status) &&
        observation.throughBlock === checkpoint.throughBlock && observation.blockHash === checkpoint.blockHash &&
        Number.isFinite(age) && age >= 0 && age <= 120000;
}

function pm2Output(args) {
    const result = spawnSync('pm2', args, { encoding: 'utf8', timeout: 10000 });
    if (result.status !== 0 || result.error) throw new Error('PM2 inspection failed');
    return result.stdout.trim();
}

function inspect(mode) {
    const checkpoints = [];
    for (const app of apps) {
        const args = app.args.map(arg => arg === '--follow' ? (mode === '--ready' ? '--status' : mode) : arg);
        const run = spawnSync(process.execPath, [app.script, ...args], {
            cwd: app.cwd, env: { ...process.env, ...app.env }, encoding: 'utf8', timeout: mode === '--ready' ? 45000 : undefined
        });
        if (run.error || run.status !== 0) {
            console.error(app.name + ': ' + (run.stderr?.trim() || 'Worker check failed.'));
            process.exitCode = 1;
            continue;
        }
        const checkpoint = JSON.parse(run.stdout.trim());
        if (mode === '--ready') {
            const pid = Number(pm2Output(['pid', app.name]));
            const lines = pm2Output(['logs', app.name, '--out', '--lines', '3', '--nostream', '--raw']).split(/\r?\n/);
            let observation;
            for (const line of lines) {
                const start = line.indexOf('{');
                if (start >= 0) {
                    try { observation = JSON.parse(line.slice(start)); } catch {}
                }
            }
            checkpoint.ready = currentObservation(checkpoint, observation, pid);
            if (checkpoint.ready) {
                checkpoint.workerObservedAt = observation.observedAt;
                checkpoint.workerPid = pid;
            }
            if (!checkpoint.ready) process.exitCode = 1;
        }
        console.log(JSON.stringify(checkpoint));
        checkpoints.push(checkpoint);
    }
    if (mode === '--ready' && checkpoints.length === apps.length) {
        checkpoints.forEach((c, i) => { if (c.ready && c.workerPid !== Number(pm2Output(['pid', apps[i].name]))) c.ready = false; });
    }
    return checkpoints;
}

function commonCheckpoint(checkpoints, now = Date.now()) {
    const [r, n] = ['registrations', 'nft-history'].map(stream => checkpoints.find(c => c.stream === stream));
    if (checkpoints.length !== 2 || ![r, n].every(c => c?.ready === true && c.status === 'caught-up' &&
        c.chainId === issuer.chainId && c.coreAddress === issuer.coreAddress && c.blocksBehind === 0 &&
        Number.isSafeInteger(c.finalized) && c.finalized > 0 && c.throughBlock === c.finalized &&
        /^0x[0-9a-f]{64}$/.test(c.blockHash) && !/^0x0+$/.test(c.blockHash))) return null;
    const observed = Math.min(Date.parse(r.workerObservedAt), Date.parse(n.workerObservedAt));
    if (!Number.isFinite(observed) || [r, n].some(c => Date.parse(c.workerObservedAt) > now) || now - observed > 120000 ||
        r.throughBlock !== n.throughBlock || r.blockHash !== n.blockHash) return null;
    return { observedAt: new Date(observed).toISOString(), throughBlock: r.throughBlock, blockHash: r.blockHash };
}

async function storeObservation(db, checkedAt, observation) {
    await db.query(`INSERT INTO artsoul_private.ordinary_worker_status
        (chain_id,core_address,checked_at,observed_at,through_block,through_hash) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (chain_id,core_address) DO UPDATE SET checked_at=EXCLUDED.checked_at, observed_at=EXCLUDED.observed_at,
        through_block=EXCLUDED.through_block, through_hash=EXCLUDED.through_hash
        WHERE artsoul_private.ordinary_worker_status.checked_at <= EXCLUDED.checked_at`,
        [issuer.chainId, issuer.coreAddress, checkedAt, observation?.observedAt ?? null, observation?.throughBlock ?? null, observation?.blockHash ?? null]);
}

async function run(mode) {
    if (!['--ready', '--publish-ready'].includes(mode)) { inspect(mode); return; }
    const checkedAt = new Date();
    let result;
    try { result = commonCheckpoint(inspect('--ready')); }
    finally {
        if (mode === '--publish-ready') {
            const { ordinaryDatabaseConnection } = await import('../sync-ordinary-history.mjs');
            const connectionString = await ordinaryDatabaseConnection({ ...process.env, ...apps[0].env });
            const db = new (require('pg').Pool)({ connectionString, max: 1, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
            try { await storeObservation(db, checkedAt, result); } finally { await db.end(); }
        }
    }
    if (!result) process.exitCode = 1;
}

if (require.main === module) {
    const mode = process.argv[2] || '--status';
    if (process.argv.length > 3 || !['--status', '--preview-next', '--ready', '--publish-ready'].includes(mode)) {
        console.error('Usage: node scripts/ordinary-indexer/check.cjs [--status|--preview-next|--ready|--publish-ready]');
        process.exitCode = 1;
    } else {
        run(mode).catch(() => {
            console.error('Could not inspect both ordinary workers. Check their named PM2 processes and private store.');
            process.exitCode = 1;
        });
    }
}

module.exports = { currentObservation, commonCheckpoint, storeObservation };
