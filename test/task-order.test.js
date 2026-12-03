const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function appFunction(name) {
  const src = new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(app)[0];
  const context = vm.createContext({});
  vm.runInContext(src, context);
  return context[name];
}

const taskOrder = appFunction('taskOrder');
const orderForSlot = appFunction('orderForSlot');

describe('taskOrder', () => {
  it('is the numeric id for a card that was never dragged', () => {
    assert.equal(taskOrder({ id: '7' }), 7);
    assert.equal(taskOrder({ id: '7', metadata: {} }), 7);
  });

  it('is metadata.order when it is a finite number', () => {
    assert.equal(taskOrder({ id: '7', metadata: { order: 2.5 } }), 2.5);
    assert.equal(taskOrder({ id: '7', metadata: { order: 0 } }), 0);
  });

  it('ignores an order that is not a finite number', () => {
    assert.equal(taskOrder({ id: '7', metadata: { order: '2' } }), 7);
    assert.equal(taskOrder({ id: '7', metadata: { order: Number.NaN } }), 7);
    assert.equal(taskOrder({ id: 'x' }), 0);
  });
});

describe('orderForSlot', () => {
  it('keeps the order of a card already between its neighbours', () => {
    assert.equal(orderForSlot(3, 2, 4), 3);
    assert.equal(orderForSlot(3, null, 4), 3);
    assert.equal(orderForSlot(3, 2, null), 3);
    assert.equal(orderForSlot(3, null, null), 3);
  });

  it('lands halfway between two cards', () => {
    assert.equal(orderForSlot(5, 1, 2), 1.5);
    assert.equal(orderForSlot(1, 4, 5), 4.5);
  });

  it('lands past the card at a column end', () => {
    assert.equal(orderForSlot(1, 5, null), 6);
    assert.equal(orderForSlot(5, null, 2), 1);
  });
});
