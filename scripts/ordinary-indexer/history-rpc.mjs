import { sequencedRead } from '../serve-rehearsal-review.mjs';

// Base's public endpoint serves at most 200 blocks per log filter. Keep the
// existing request pacing and verify every subrange before combining results.
export function ordinaryHistoryRpc(url, read = sequencedRead(url)) {
    if (new URL(url).origin !== 'https://sepolia.base.org') return read;
    const fetch = async (method, params) => {
        const filter = params?.[0];
        if (method !== 'eth_getLogs' || !filter?.fromBlock || !filter.toBlock) return read(method, params);
        const from = BigInt(filter.fromBlock), to = BigInt(filter.toBlock);
        if (to - from < 200n) return read(method, params);
        if (to - from >= 10000n) throw new Error('Ordinary log window exceeds its bound');
        const logs = [];
        for (let first = from; first <= to; first += 200n) {
            const last = first + 199n > to ? to : first + 199n;
            const page = await read(method, [{ ...filter, fromBlock: '0x' + first.toString(16), toBlock: '0x' + last.toString(16) }]);
            if (!Array.isArray(page) || logs.length + page.length > 10000 || page.some(log =>
                typeof log?.blockNumber !== 'string' || !/^0x[0-9a-f]+$/i.test(log.blockNumber) ||
                BigInt(log.blockNumber) < first || BigInt(log.blockNumber) > last)) {
                throw new Error('Ordinary RPC returned an invalid log subrange');
            }
            logs.push(...page);
        }
        return logs;
    };
    return Object.assign(fetch, { origin: read.origin });
}
