const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { contextUse } = require('../public/context-window');

const use = (size, usedPct, autoCompact) => {
  const { size: limit, compacts, usedTokens, pct } = contextUse({ context_window_size: size, used_percentage: usedPct }, autoCompact);
  return [limit, compacts, usedTokens, pct];
};

describe('contextUse', () => {
  it('measures against the compact point when it comes before the model window', () => {
    assert.deepEqual(use(1000000, 10, { window: 250000, pct: null }), [250000, true, 100000, 40]);
    assert.deepEqual(use(1000000, 10, { window: null, pct: 80 }), [800000, true, 100000, 12.5]);
    assert.deepEqual(use(1000000, 10, { window: 500000, pct: 50 }), [250000, true, 100000, 40]);
    assert.deepEqual(use(1000000, 90, { window: 250000, pct: null }), [250000, true, 900000, 100]);
  });

  it('measures against the model window without a compact point below it', () => {
    assert.deepEqual(use(200000, 10, null), [200000, false, 20000, 10]);
    assert.deepEqual(use(200000, 10, { window: 250000, pct: null }), [200000, false, 20000, 10]);
    assert.deepEqual(use(0, 10, { window: 250000, pct: null }), [0, false, 0, 10]);
    assert.deepEqual(contextUse({}, null), { modelSize: 0, size: 0, compacts: false, usedTokens: 0, pct: 0 });
  });
});
