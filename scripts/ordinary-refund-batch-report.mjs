// Inputs come from the finalized batch reader and the independent transaction fee check.
export function refundBatchReport(batch, fees) {
    const reviewedLimit = 8;
    const matchesReviewedLimits = batch.configuredBatchLimit === String(reviewedLimit) && batch.configuredGasArgument === '30000';
    let delivered = 0n;
    let credited = 0n;
    for (const { disposition, amountWei } of batch.entries) {
        if (disposition === 'delivered') delivered += BigInt(amountWei);
        else if (disposition === 'credited-for-withdrawal') credited += BigInt(amountWei);
        else throw new Error('Unknown refund entry disposition');
    }
    return {
        batch, fees, matchesReviewedLimits,
        fullReviewedBatchObserved: matchesReviewedLimits && batch.entries.length === reviewedLimit,
        refundAmountsWei: { processed: (delivered + credited).toString(), delivered: delivered.toString(),
            creditedForWithdrawal: credited.toString() },
        perRecipientGasMeasurement: 'not_in_receipt'
    };
}
