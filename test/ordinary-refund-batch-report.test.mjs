import assert from 'node:assert/strict';
import test from 'node:test';
import { refundBatchReport } from '../scripts/ordinary-refund-batch-report.mjs';

// Synthetic decoded entries for one recurring creditor. Fees belong to the whole transaction.
const amount = 10000000000000001n;
const fees = { gasUsed: '100', executionFeeWei: '200', l1DataFeeWei: '1', networkFeeWei: '201' };
function report(count, overrides = {}) {
    const entries = Array.from({ length: count }, (_, i) => ({
        entry: String(i), logIndex: i + 1, creditor: '0x' + '11'.repeat(20),
        amountWei: (amount + BigInt(i)).toString(), disposition: i % 2 === 0 ? 'delivered' : 'credited-for-withdrawal'
    }));
    return refundBatchReport({ entries, requestedEntries: '8', processedEntries: count,
        configuredBatchLimit: '8', configuredGasArgument: '30000', ...overrides }, fees);
}

test('eight requested with a partial or empty receipt records only observed refund amounts', () => {
    const partial = report(2);
    assert.equal(partial.matchesReviewedLimits, true);
    assert.equal(partial.fullReviewedBatchObserved, false);
    assert.deepEqual(partial.refundAmountsWei, { processed: '20000000000000003', delivered: '10000000000000001',
        creditedForWithdrawal: '10000000000000002' });
    const empty = report(0);
    assert.equal(empty.fullReviewedBatchObserved, false);
    assert.deepEqual(empty.refundAmountsWei, { processed: '0', delivered: '0', creditedForWithdrawal: '0' });
});

test('eight processed entries for a repeated creditor fill the reviewed batch only at the reviewed limits', () => {
    const full = report(8);
    assert.equal(full.fullReviewedBatchObserved, true);
    assert.deepEqual(full.refundAmountsWei, { processed: '80000000000000036', delivered: '40000000000000016',
        creditedForWithdrawal: '40000000000000020' });
    assert.deepEqual(full.fees, fees);
    assert.equal(full.perRecipientGasMeasurement, 'not_in_receipt');
    for (const config of [{ configuredBatchLimit: '9' }, { configuredGasArgument: '31000' }]) {
        const other = report(8, config);
        assert.equal(other.matchesReviewedLimits, false);
        assert.equal(other.fullReviewedBatchObserved, false);
    }
});

test('a fully processed batch can consist entirely of withdrawable credits', () => {
    const { batch } = report(8);
    const entries = batch.entries.map(entry => ({ ...entry, disposition: 'credited-for-withdrawal' }));
    const full = refundBatchReport({ ...batch, entries }, fees);
    assert.equal(full.fullReviewedBatchObserved, true);
    assert.deepEqual(full.refundAmountsWei, { processed: '80000000000000036', delivered: '0',
        creditedForWithdrawal: '80000000000000036' });
});
