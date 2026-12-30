const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { cleanRail, railsFromMaps, sessionOwner, addonsOfRail, staleSessionRails, railItems, shownItem, itemToFocus, itemToPeek, stepItem } = require('../public/rail');

describe('the record of the rail', () => {
  it('leaves out what is not set, and has the same key order for the same content', () => {
    assert.deepEqual(cleanRail({ open: undefined, last: null, collapsed: false, post: undefined, marked: {}, id: 't1' }), { open: null });
    const rail = { marked: { p1: 'new' }, post: 'p1', docked: true, last: 'a1', open: 'show' };
    assert.equal(JSON.stringify(cleanRail(rail)), '{"open":"show","last":"a1","docked":true,"post":"p1","marked":{"p1":"new"}}');
  });

  it('is made from the three older maps', () => {
    const views = {
      closed: { closed: true, docked: true, post: 'p1', marked: { p2: 'new' } },
      open: { docked: true, post: 'p1' },
      addon: { closed: true, post: 'p1' },
      old: 'expanded',
    };
    assert.deepEqual(railsFromMaps(views, { addon: 'a1', only: 'a2' }, { closed: 'show', addon: 'a1' }), {
      closed: { open: null, last: 'show', docked: true, post: 'p1', marked: { p2: 'new' } },
      open: { open: 'show', docked: true, post: 'p1' },
      addon: { open: 'a1', last: 'a1', post: 'p1' },
      old: { open: 'show', expanded: true },
      only: { open: 'a2', collapsed: true },
    });
  });
});

describe('the record of a session with no terminal', () => {
  it('has the add-ons of the terminal, not the card', () => {
    assert.deepEqual(addonsOfRail({ open: 'a1', last: 'a1', docked: true, post: 'p1' }), { open: 'a1', last: 'a1' });
    assert.deepEqual(addonsOfRail({ open: 'show', last: 'show' }), { open: null, last: null });
  });

  it('goes when it is one of the oldest, and a terminal never does', () => {
    const rails = Object.fromEntries(['t1', ...Array.from({ length: 102 }, (_, i) => sessionOwner(`x${i}`)), 't2'].map((id) => [id, {}]));
    assert.deepEqual(staleSessionRails(rails), ['s:x0', 's:x1']);
    assert.deepEqual(staleSessionRails({ t1: {}, 's:a': {} }), []);
  });
});

describe('the items of the rail', () => {
  it('has the card first, while there are posts', () => {
    assert.deepEqual(railItems(['a1', 'a2'], true), ['show', 'a1', 'a2']);
    assert.deepEqual(railItems(['a1'], false), ['a1']);
  });

  it('shows the open item while it is on the rail', () => {
    assert.equal(shownItem({ open: 'a1' }, ['show', 'a1']), 'a1');
    assert.equal(shownItem({ open: 'gone' }, ['show', 'a1']), null);
    assert.equal(shownItem({ open: 'show' }, ['a1']), null);
    assert.equal(shownItem({ open: null }, ['a1']), null);
  });

  it('gives the focus to the last item, else the first', () => {
    assert.equal(itemToFocus({ last: 'a2' }, ['show', 'a1', 'a2']), 'a2');
    assert.equal(itemToFocus({ last: 'gone' }, ['show', 'a1']), 'show');
    assert.equal(itemToFocus({}, []), null);
  });

  it('peeks at the last item, else at the first add-on, else at the card', () => {
    assert.equal(itemToPeek({ last: 'a2' }, ['show', 'a1', 'a2']), 'a2');
    assert.equal(itemToPeek({ last: 'show' }, ['show', 'a1']), 'show');
    assert.equal(itemToPeek({ last: 'gone' }, ['show', 'a1']), 'a1');
    assert.equal(itemToPeek({}, ['show']), 'show');
    assert.equal(itemToPeek({}, []), null);
  });

  it('steps round, from either end when nothing is open', () => {
    const items = ['show', 'a1', 'a2'];
    assert.deepEqual([stepItem(items, 'a2', 1), stepItem(items, 'show', -1)], ['show', 'a2']);
    assert.deepEqual([stepItem(items, null, 1), stepItem(items, null, -1)], ['show', 'a2']);
    assert.equal(stepItem([], null, 1), null);
  });
});
