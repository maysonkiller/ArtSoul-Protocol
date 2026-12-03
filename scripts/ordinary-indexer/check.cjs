const { spawnSync } = require('node:child_process');
const { apps } = require('./ecosystem.config.cjs');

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
    for (const app of apps) {
        const args = app.args.map(arg => arg === '--follow' ? (mode === '--ready' ? '--status' : mode) : arg);
        const run = spawnSync(process.execPath, [app.script, ...args], {
            cwd: app.cwd, env: { ...process.env, ...app.env }, encoding: 'utf8'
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
            if (!checkpoint.ready) process.exitCode = 1;
        }
        console.log(JSON.stringify(checkpoint));
    }
}

if (require.main === module) {
    const mode = process.argv[2] || '--status';
    if (process.argv.length > 3 || !['--status', '--preview-next', '--ready'].includes(mode)) {
        console.error('Usage: node scripts/ordinary-indexer/check.cjs [--status|--preview-next|--ready]');
        process.exitCode = 1;
    } else {
        try { inspect(mode); } catch {
            console.error('Could not inspect both ordinary workers. Check their named PM2 processes and private store.');
            process.exitCode = 1;
        }
    }
}

module.exports = { currentObservation };
