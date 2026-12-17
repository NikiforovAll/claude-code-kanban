const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const src = /^function contextLevel\([^)]*\) \{[\s\S]*?^\}/m.exec(app)[0];
const context = vm.createContext({});
vm.runInContext(src, context);
const { contextLevel } = context;

describe('contextLevel', () => {
  it('is neutral below the soft limit', () => {
    assert.equal(contextLevel(170000, 250000, 200000, 0.9), 'neutral');
  });

  it('is amber from the soft limit', () => {
    assert.equal(contextLevel(200000, 250000, 200000, 0.9), 'amber');
    assert.equal(contextLevel(600000, 1000000, 200000, 0.8), 'amber');
  });

  it('is red in the last 10% before a known compact point', () => {
    assert.equal(contextLevel(225000, 250000, 200000, 0.9), 'red');
  });

  it('is red in the last 20% of a bare model window', () => {
    assert.equal(contextLevel(155000, 200000, 200000, 0.8), 'neutral');
    assert.equal(contextLevel(160000, 200000, 200000, 0.8), 'red');
    assert.equal(contextLevel(800000, 1000000, 200000, 0.8), 'red');
  });

  it('goes red before amber when the compact point sits near the soft limit', () => {
    assert.equal(contextLevel(190000, 200000, 200000, 0.9), 'red');
  });

  it('skips amber when the soft limit is off', () => {
    assert.equal(contextLevel(600000, 1000000, 0, 0.8), 'neutral');
    assert.equal(contextLevel(950000, 1000000, 0, 0.8), 'red');
  });

  it('never goes red without a known size', () => {
    assert.equal(contextLevel(500000, 0, 200000, 0.8), 'amber');
  });
});
