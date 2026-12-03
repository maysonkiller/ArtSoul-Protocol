const path = require('node:path');
const sale = require('../../docs/testnet/ordinary-auction-1-settlement.json');

const root = path.resolve(__dirname, '../..');
const pair = 'docs/testnet/ordinary-auction-1-settlement.json';
const worker = {
    cwd: root,
    script: 'scripts/sync-ordinary-history.mjs',
    instances: 1,
    exec_mode: 'fork',
    watch: false,
    autorestart: true,
    stop_exit_codes: [0, 78],
    exp_backoff_restart_delay: 1000,
    kill_timeout: 30000,
    time: true,
    env: {
        ARTSOUL_ORDINARY_DATABASE_FILE: '/etc/artsoul/ordinary-base-sepolia/database-url',
        ARTSOUL_ORDINARY_RPC_URL: 'https://sepolia.base.org',
        ARTSOUL_ORDINARY_RPC_CHECK_URL: 'https://base-sepolia-rpc.publicnode.com',
        ARTSOUL_ORDINARY_CATCHUP_DELAY_MS: '10000'
    }
};

module.exports = {
    apps: [
        { ...worker, name: 'artsoul-ordinary-registrations',
            env: { ...worker.env, ARTSOUL_ORDINARY_RANGE_BLOCKS: '1000', ARTSOUL_ORDINARY_EMPTY_REGISTRATION_BLOCKS: '1000000' },
            args: [pair, String(sale.registration.blockNumber), '0x1a6b9b7be2c2a0b6df9291e1b5b5391b8329231904661ff9a3dcd230ff2bc418',
                '--follow', '--registrations'] },
        { ...worker, name: 'artsoul-ordinary-nfts',
            env: { ...worker.env, ARTSOUL_ORDINARY_RANGE_BLOCKS: '50000',
                ARTSOUL_ORDINARY_ARCHIVE_RPC_URL: 'https://base-sepolia.gateway.tenderly.co' },
            args: [pair, String(sale.blockNumber), sale.mintBlockEvidence.previousBlockHash, '--follow'] }
    ]
};
