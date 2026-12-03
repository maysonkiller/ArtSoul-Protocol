import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedSlide, earlierRecord } from '../src/ui/pilot-catalog.js';
import { rehearsalCore, rehearsalNft } from '../scripts/rehearsal-review/deployment.mjs';
const hash = '0x' + '1'.repeat(64);
test('a display approval binds the receipt, issuer, exact media and public labels', () => {
    const artwork = {core_address:rehearsalCore, nft_address:rehearsalNft, moderation_hidden:false, transaction_hash:hash};
    const slide = {href:'/artwork/1?core_address=' + rehearsalCore + '&nft_address=' + rehearsalNft,
        image:'/approved.png', title:'Reviewed', creator:'Artist', artwork};
    const approvals = [{...slide, registration:hash}];
    assert.equal(approvedSlide(slide), false);
    assert.equal(approvedSlide(slide, approvals), true);
    for (const key of ['image','title','creator','href']) assert.equal(approvedSlide({...slide,[key]:'changed'}, approvals), false);
    assert.equal(approvedSlide({...slide,artwork:{...artwork,moderation_hidden:true}}, approvals), false);
});
test('chain-only archive excludes ambiguous registrations even with the same number', () => {
    const row = {source:'v41_projection',chain_id:84532,artwork_id:'1',id:'v41:84532:1',
        block_number:41984340,transaction_hash:hash};
    assert.equal(earlierRecord(row), true);
    for (const change of [{block_number:63521080},{core_address:rehearsalCore},{moderation_hidden:true}])
        assert.equal(earlierRecord({...row,...change}), false);
});
