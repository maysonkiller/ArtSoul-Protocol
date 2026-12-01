const assert = require('node:assert/strict');

function assertWarmProjectionReads(calls, expectedArtworks) {
  const chains = new Set(expectedArtworks.map(row => String(row.chain_id)));
  assert.equal(calls.length, 1 + chains.size, 'one identity batch and one visibility batch per fixture chain');
  assert.match(calls[0], /^public_profile_content\?/);
  const visibility = calls.slice(1).map(path => {
    const [table, query] = path.split('?');
    assert.equal(table, 'artwork_moderation_visibility', 'warm reads must reuse the lifecycle snapshot');
    return new URLSearchParams(query);
  });

  for (const chain of chains) {
    const ids = expectedArtworks.filter(row => String(row.chain_id) === chain).map(row => String(row.artwork_id));
    const batch = visibility.find(query => query.get('chain_id') === `eq.${chain}`);
    assert.ok(batch, `missing visibility read for chain ${chain}`);
    assert.equal(batch.get('select'), 'chain_id,artwork_id::text,hidden');
    assert.equal(batch.get('limit'), String(ids.length));
    if (ids.length === 1) {
      assert.equal(batch.get('artwork_id'), `eq.${ids[0]}`);
    } else {
      const filter = /^in\.\(([0-9,]+)\)$/.exec(batch.get('artwork_id'));
      assert.ok(filter, 'a multi-artwork visibility batch must specify its IDs');
      assert.deepEqual(filter[1].split(',').sort(), ids.sort());
    }
  }
}

module.exports = { assertWarmProjectionReads };
