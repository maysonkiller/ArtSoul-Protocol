import assert from 'node:assert/strict';
import test from 'node:test';
import { ARCHIVED_DRAFT_KEY, DRAFT_KEY, createDraft, isRetiredCollectionDraft, MECHANISMS, parseDraft, saveDraft, supportsPhaseCallReview } from '../src/features/collections/launch-config.js';
import { prepareDeploymentReview } from '../src/features/collections/phase-call-review.js';

test('a saved paid-place draft remains an exact exportable archive through a new draft save', () => {
    const historical = createDraft();
    Object.assign(historical.phases[0], { mechanism: 'mint-reservation', reservation: { redemptionHours: '36', mintPriceEth: '0.8' } });
    const raw = JSON.stringify(historical, null, 2);
    const data = new Map([[DRAFT_KEY,raw]]);
    const storage = { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, value) };
    assert.deepEqual(parseDraft(raw), historical);
    assert.equal(isRetiredCollectionDraft(historical), true);
    assert.equal(Object.hasOwn(MECHANISMS, 'mint-reservation'), false);
    assert.equal(supportsPhaseCallReview(historical), false);
    assert.throws(() => prepareDeploymentReview(raw));
    saveDraft(storage, createDraft());
    assert.equal(storage.getItem(ARCHIVED_DRAFT_KEY), raw);
    assert.equal(isRetiredCollectionDraft(parseDraft(storage.getItem(DRAFT_KEY))), false);
    historical.phases[0].mechanism = 'fixed';
    assert.equal(isRetiredCollectionDraft(historical), true);
    assert.throws(() => prepareDeploymentReview(JSON.stringify(historical)));
});
