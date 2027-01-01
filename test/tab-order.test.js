const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { cleanRow, openRow, rowStops, stepMove, changeRow, defaultTabs } = require('../public/tab-order');

const group = (id, ids, over) => ({ id, name: id, color: 'blue', ids, ...over });
const row = (over) => ({ order: [], groups: [], splits: [], closed: [], ...over });
const tabs = (panes, addons = [], hidden = []) => ({ ids: defaultTabs([...addons, ...panes]), hidden });
const P = tabs(['p1', 'p2', 'p3', 'p4']);
const strip = (r, t = P) => rowStops(openRow(r, t)).flatMap((s) => s.items).map((it) => `${it.ids.join('|')}${it.group ? `@${it.group.id}` : ''}`);
const after = (r, change, t = P) => {
  const next = changeRow(r, t, change);
  return next && strip(next, t);
};
const move = (id, near, isAfter) => ({ kind: 'move', id, near, after: isAfter });

describe('the tab row', () => {
  it('is terminal, board, add-ons and panes with no saved row', () => {
    assert.deepEqual(strip(undefined, tabs(['p1'], ['a1'])), ['terminal', 'board', 'a1', 'p1']);
    assert.deepEqual(strip(undefined, tabs(['p1'], ['a1'], ['terminal'])), ['board', 'a1', 'p1']);
  });

  it('starts with the tab of the First tab setting, and an unknown value gives the terminal', () => {
    const first = (value, saved, hidden = []) => strip(saved, { ids: defaultTabs(['a1', 'p1'], value), hidden });
    assert.deepEqual(first('board'), ['board', 'terminal', 'a1', 'p1']);
    assert.deepEqual(first('board', undefined, ['terminal']), ['board', 'a1', 'p1']);
    for (const value of ['terminal', undefined, null, 'p1', 'Board']) assert.deepEqual(first(value), ['terminal', 'board', 'a1', 'p1']);
    assert.deepEqual(first('board', row({ groups: [group('g', ['p1'])] })), ['board', 'terminal', 'a1', 'p1@g']);
  });

  it('keeps a saved order with either First tab setting, and a new add-on goes after the two', () => {
    const saved = row({ order: ['terminal', 'p1', 'board', 'p2'] });
    for (const value of ['terminal', 'board']) {
      const t = { ids: defaultTabs(['a1', 'p1', 'p2'], value) };
      assert.deepEqual(strip(saved, t), ['terminal', 'p1', 'board', 'a1', 'p2']);
    }
    const t = { ids: defaultTabs(['a1', 'p1'], 'board') };
    assert.deepEqual(changeRow(undefined, t, { kind: 'split', l: 'a1', r: 'p1' }).order, []);
    assert.deepEqual(changeRow(undefined, t, move('p1', 'terminal', false)).order, ['board', 'p1', 'terminal', 'a1']);
  });

  it('leaves out tabs that are gone, and puts a new pane last and a new add-on after board and terminal', () => {
    const saved = row({ order: ['p1', 'board', 'a1', 'p9', 'terminal', 'p2'] });
    assert.deepEqual(strip(saved, tabs(['p1', 'p2', 'p3'], ['a1', 'a2'])), ['p1', 'board', 'a1', 'terminal', 'a2', 'p2', 'p3']);
    assert.deepEqual(strip(saved, tabs(['p2'], [])), ['board', 'terminal', 'p2']);
  });

  it('shows a group at the place of its first tab, and a split in the group of either side', () => {
    assert.deepEqual(strip(row({ groups: [group('g', ['p2', 'p4'])] })), ['terminal', 'board', 'p1', 'p2@g', 'p4@g', 'p3']);
    const r = row({ groups: [group('g', ['p3', 'p1'])], splits: [{ l: 'p2', r: 'p3' }, { l: 'board', r: 'p1' }] });
    assert.deepEqual(strip(r), ['terminal', 'board|p1', 'p2|p3@g', 'p4']);
  });

  it('has an add-on, and a split with one, in no group', () => {
    const r = row({ groups: [group('g', ['a1', 'p1', 'p2'])], splits: [{ l: 'a2', r: 'p1' }] });
    assert.deepEqual(strip(r, tabs(['p1', 'p2'], ['a1', 'a2'])), ['terminal', 'board', 'a1', 'a2|p1', 'p2@g']);
  });

  it('counts a group as one stop', () => {
    const stops = rowStops(openRow(row({ groups: [group('g', ['p2', 'p3'])] }), P));
    assert.deepEqual(stops.map((s) => `${s.group?.id ?? '-'}:${s.items.map((it) => it.ids.join('|'))}`), ['-:terminal', '-:board', '-:p1', 'g:p2,p3', '-:p4']);
  });

  it('drops an empty group, a tab in a second group or split, and a split without both sides', () => {
    const r = row({
      groups: [group('a', ['p9']), group('b', ['p1', 'p9']), group('c', ['p1', 'p2'])],
      splits: [{ l: 'p1', r: 'p9' }, { l: 'p1', r: 'p2' }, { l: 'p2', r: 'p3' }, { l: 'p4', r: 'p4' }],
    });
    const open = openRow(r, P);
    assert.deepEqual(open.groups.map((g) => [g.id, g.ids]), [['b', ['p1']], ['c', ['p2']]]);
    assert.deepEqual(open.splits, [{ l: 'p1', r: 'p2' }]);
  });

  it('is cleaned of wrong types and of a color that is not in the palette', () => {
    assert.deepEqual(cleanRow({ order: ['p1', 7], groups: [null, { id: 'g', color: 'red;x', ids: ['p1', {}] }], splits: [{ l: 'p1' }, { l: 'a', r: 'b', f: 'l' }] }), {
      order: ['p1'], groups: [{ id: 'g', name: '', color: 'blue', ids: ['p1'] }], splits: [{ l: 'a', r: 'b' }], closed: [],
    });
    assert.deepEqual(cleanRow({ closed: ['board', 'terminal', 'p1', 'a2', 3] }).closed, ['board', 'a2']);
    for (const bad of [undefined, null, 'x', { order: 'p1', groups: {}, splits: 1 }]) assert.deepEqual(cleanRow(bad), row());
  });
});

describe('a change of the tab row', () => {
  it('moves any tab next to any other', () => {
    assert.deepEqual(after(undefined, move('board', 'p2', true)), ['terminal', 'p1', 'p2', 'board', 'p3', 'p4']);
    assert.deepEqual(after(undefined, move('p4', 'terminal', false)), ['p4', 'terminal', 'board', 'p1', 'p2', 'p3']);
    assert.deepEqual(changeRow(undefined, P, move('p2', 'p1', true)), row(), 'a move that changes nothing saves no order');
  });

  it('moves a split as one, on either side of the move', () => {
    const r = row({ splits: [{ l: 'p2', r: 'p3' }] });
    assert.deepEqual(after(r, move('p2', 'p4', true)), ['terminal', 'board', 'p1', 'p4', 'p2|p3']);
    assert.deepEqual(after(r, move('p4', 'p3', false)), ['terminal', 'board', 'p1', 'p4', 'p2|p3']);
    assert.deepEqual(after(r, move('p2', 'p3', true)), strip(r));
  });

  it('puts a pane in the group it lands in, and takes it out of its own', () => {
    const r = row({ groups: [group('g', ['p1', 'p2'])] });
    assert.deepEqual(after(r, move('p4', 'p1', true)), ['terminal', 'board', 'p1@g', 'p4@g', 'p2@g', 'p3']);
    const later = row({ order: ['p3', 'p1', 'p2', 'p4'], groups: [group('g', ['p2', 'p4'])] });
    assert.deepEqual(after(later, move('p3', 'p2', true)).filter((t) => t.startsWith('p')), ['p1', 'p2@g', 'p3@g', 'p4@g']);
    assert.deepEqual(after(r, move('p1', 'p3', true)), ['terminal', 'board', 'p2@g', 'p3', 'p1', 'p4']);
    assert.deepEqual(after(row({ groups: [group('g', ['p1'])] }), move('p1', 'p2', true)), ['terminal', 'board', 'p2', 'p1', 'p3', 'p4']);
  });

  it('puts board, terminal and an add-on past the whole group', () => {
    const r = row({ groups: [group('g', ['p1', 'p2'])] });
    const t = tabs(['p1', 'p2', 'p3'], ['a1']);
    assert.deepEqual(after(r, move('a1', 'p1', true), t), ['terminal', 'board', 'p1@g', 'p2@g', 'a1', 'p3']);
    assert.deepEqual(after(r, move('board', 'p1', true), t), ['terminal', 'a1', 'p1@g', 'p2@g', 'board', 'p3']);
    assert.deepEqual(after(r, move('p3', 'p2', false), t), ['terminal', 'board', 'a1', 'p1@g', 'p3@g', 'p2@g']);
  });

  it('splits, puts beside and unsplits', () => {
    const r = row({ splits: [{ l: 'p1', r: 'p2' }] });
    assert.deepEqual(changeRow(r, P, { kind: 'split', l: 'p3', r: 'p1' }).splits, [{ l: 'p3', r: 'p1' }]);
    assert.deepEqual(changeRow(r, P, { kind: 'beside', id: 'p3', beside: 'p2' }).splits, [{ l: 'p3', r: 'p2' }]);
    assert.deepEqual(changeRow(r, P, { kind: 'beside', id: 'p3', beside: 'p4' }).splits, [{ l: 'p1', r: 'p2' }, { l: 'p4', r: 'p3' }]);
    assert.deepEqual(changeRow(r, P, { kind: 'beside', id: 'p1', beside: 'p2' }), r);
    assert.deepEqual(changeRow(r, P, { kind: 'unsplit', id: 'p2' }), row());
  });

  it('keeps a split with a hidden terminal, until its other side takes another', () => {
    const r = row({ splits: [{ l: 'terminal', r: 'p1' }] });
    const quake = tabs(['p1', 'p2', 'p3'], [], ['terminal']);
    assert.deepEqual(changeRow(r, quake, { kind: 'unsplit', id: 'p1' }), r);
    assert.deepEqual(changeRow(r, quake, { kind: 'split', l: 'p2', r: 'p3' }).splits.length, 2);
    assert.deepEqual(changeRow(r, quake, { kind: 'split', l: 'p1', r: 'p2' }).splits, [{ l: 'p1', r: 'p2' }]);
    assert.deepEqual(changeRow(r, quake, move('p1', 'p3', true)).order, ['terminal', 'board', 'p2', 'p3', 'p1']);
  });

  it('groups by id, by name or in a new group, and takes tabs out', () => {
    const r = row({ groups: [group('g', ['p1'], { name: 'Docs' })] });
    assert.deepEqual(changeRow(r, P, { kind: 'group', ids: ['p2'], to: 'g' }).groups[0].ids, ['p1', 'p2']);
    assert.deepEqual(changeRow(r, P, { kind: 'group', ids: ['p2'], to: 'x', name: 'docs', create: true }).groups[0].ids, ['p1', 'p2']);
    assert.deepEqual(changeRow(r, P, { kind: 'group', ids: ['p2'], to: 'x', name: 'New', create: true }).groups[1], group('x', ['p2'], { name: 'New', color: 'purple' }));
    assert.equal(changeRow(r, P, { kind: 'group', ids: ['p2'], to: 'gone' }), null);
    assert.deepEqual(changeRow(r, P, { kind: 'group', ids: ['p1'], to: null }).groups, []);
    assert.equal(changeRow(r, P, { kind: 'group', ids: ['board'], to: 'g' }), null);
  });

  it('labels and removes a group', () => {
    const r = row({ groups: [group('g', ['p1'])] });
    assert.deepEqual(changeRow(r, P, { kind: 'label', group: 'g', name: 'Two', color: 'red' }).groups, [group('g', ['p1'], { name: 'Two', color: 'red' })]);
    assert.equal(changeRow(r, P, { kind: 'label', group: 'g', color: 'nope' }), null);
    assert.equal(changeRow(r, P, { kind: 'label', group: 'x', name: 'Two' }), null);
    assert.deepEqual(changeRow(r, P, { kind: 'ungroup', group: 'g' }), row());
  });

  it('is null when it names no tab, a hidden one, or an unknown kind', () => {
    const quake = tabs(['p1', 'p2'], [], ['terminal']);
    for (const c of [undefined, {}, { kind: 'constructor' }, move('p9', 'p1', true), move('p1', 'p1', true), move('p1', 'p2'), move('p1', 'terminal', true), { kind: 'split', l: 'p1', r: 'terminal' }, { kind: 'unsplit' }]) assert.equal(changeRow(undefined, quake, c), null);
  });
});

describe('one step of a tab', () => {
  // The rows after each press. `closed` names the collapsed groups.
  const walk = (r, id, steps, { t = P, closed = [] } = {}) => {
    const rows = [];
    for (const step of steps) {
      const open = openRow(r, t);
      const change = stepMove(rowStops({ ...open, groups: open.groups.map((g) => ({ ...g, closed: closed.includes(g.id) })) }), id, step);
      if (!change) rows.push(null);
      else {
        r = changeRow(r, t, change);
        assert.deepEqual(changeRow(r, t, change) ?? r, r, 'a change that is applied twice gives the same row');
        rows.push(strip(r, t).join(' '));
      }
    }
    return rows;
  };
  const G = (...ids) => ({ groups: [group('g', ids)] });

  it('changes place with the neighbor, and stops at the ends', () => {
    assert.deepEqual(walk(undefined, 'p3', [1, 1]), ['terminal board p1 p2 p4 p3', null]);
    assert.deepEqual(walk(undefined, 'board', [-1, -1]), ['board terminal p1 p2 p3 p4', null]);
  });

  it('moves a split as one from either side, and goes past a split', () => {
    const r = row({ splits: [{ l: 'p2', r: 'p3' }] });
    for (const id of ['p2', 'p3']) assert.deepEqual(walk(r, id, [1, -1, -1]), ['terminal board p1 p4 p2|p3', 'terminal board p1 p2|p3 p4', 'terminal board p2|p3 p1 p4']);
    assert.deepEqual(walk(r, 'p1', [1, -1]), ['terminal board p2|p3 p1 p4', 'terminal board p1 p2|p3 p4']);
  });

  it('joins a group, walks through it and leaves it, both ways', () => {
    const r = row(G('p2', 'p3'));
    const right = ['p1@g p2@g p3@g p4', 'p2@g p1@g p3@g p4', 'p2@g p3@g p1@g p4', 'p2@g p3@g p1 p4', 'p2@g p3@g p4 p1'].map((s) => `terminal board ${s}`);
    assert.deepEqual(walk(r, 'p1', [1, 1, 1, 1, 1, 1]), [...right, null]);
    const back = walk(r, 'p1', [1, 1, 1, 1, 1, -1, -1, -1, -1, -1]).slice(5);
    assert.deepEqual(back, [...right.slice(0, 4).reverse(), 'terminal board p1 p2@g p3@g p4']);
  });

  it('leaves a group at the end or the start of the row', () => {
    assert.deepEqual(walk(row(G('p3', 'p4')), 'p4', [1, 1]), ['terminal board p1 p2 p3@g p4', null]);
    const first = row({ order: ['p1', 'p2', 'terminal', 'board', 'p3', 'p4'], ...G('p1', 'p2') });
    assert.deepEqual(walk(first, 'p1', [-1, -1]), ['p1 p2@g terminal board p3 p4', null]);
  });

  it('puts the board, the terminal and an add-on past the whole group', () => {
    const t = tabs(['p1', 'p2', 'p3'], ['a1']);
    const r = row({ ...G('p1', 'p2') });
    assert.deepEqual(walk(r, 'a1', [1, -1], { t }), ['terminal board p1@g p2@g a1 p3', 'terminal board a1 p1@g p2@g p3']);
    assert.deepEqual(walk(row({ order: ['terminal', 'a1', 'board', 'p1', 'p2', 'p3'], ...G('p1', 'p2') }), 'board', [1], { t }), ['terminal a1 p1@g p2@g board p3']);
  });

  it('takes a split of two files through a group as one tab, and one with the board past it', () => {
    const r = row({ order: ['terminal', 'board', 'p1', 'p2', 'p3', 'p4'], splits: [{ l: 'p1', r: 'p2' }], ...G('p3') });
    assert.deepEqual(walk(r, 'p2', [1, 1, 1]), ['p1|p2@g p3@g p4', 'p3@g p1|p2@g p4', 'p3@g p1|p2 p4'].map((s) => `terminal board ${s}`));
    assert.deepEqual(walk(row({ splits: [{ l: 'board', r: 'p1' }], ...G('p2', 'p3') }), 'p1', [1]), ['terminal p2@g p3@g board|p1 p4']);
  });

  it('goes past a collapsed group', () => {
    const r = row(G('p2', 'p3'));
    assert.deepEqual(walk(r, 'p1', [1, -1], { closed: ['g'] }), ['terminal board p2@g p3@g p1 p4', 'terminal board p1 p2@g p3@g p4']);
    assert.deepEqual(walk(r, 'board', [1], { closed: ['g'] })[0], 'terminal p1 board p2@g p3@g p4');
  });

  it('removes a group with its last tab, and goes from one group to the next', () => {
    const r = row({ groups: [group('g', ['p1']), group('h', ['p2', 'p3'])] });
    assert.deepEqual(walk(r, 'p1', [1, 1]), ['terminal board p1 p2@h p3@h p4', 'terminal board p1@h p2@h p3@h p4']);
    assert.deepEqual(changeRow(r, P, { kind: 'group', ids: ['p1'], to: null }).groups.map((g) => g.id), ['h']);
  });

  it('skips a tab that is off screen', () => {
    const t = tabs(['p1', 'p2'], ['a1', 'a2'], ['a1', 'terminal']);
    assert.deepEqual(walk(row({ closed: ['a2'] }), 'board', [1, -1, -1], { t }), ['p1 board p2', 'board p1 p2', null]);
  });
});

describe('a split and the groups of its tabs', () => {
  const beside = (id, on) => ({ kind: 'beside', id, beside: on });
  const G2 = { groups: [group('g', ['p1', 'p2']), group('h', ['p3', 'p4'])] };
  const ends = (r, change) => {
    const split = changeRow(r, P, change);
    return [strip(split).slice(1).join(' '), strip(changeRow(split, P, { kind: 'unsplit', id: change.id ?? change.l })).slice(1).join(' ')];
  };

  it('shows in the group of its tabs, or outside with the board, and each tab goes back', () => {
    const r = row({ groups: [group('g', ['p1', 'p2'])] });
    const was = 'board p1@g p2@g p3 p4';
    assert.deepEqual(ends(r, beside('p2', 'p1')), ['board p1|p2@g p3 p4', was]);
    assert.deepEqual(ends(r, beside('p3', 'p2')), ['board p1@g p2|p3@g p4', was]);
    assert.deepEqual(ends(r, beside('p2', 'p3')), ['board p1@g p3|p2@g p4', was]);
    assert.deepEqual(ends(r, beside('p1', 'board')), ['board|p1 p2@g p3 p4', was]);
  });

  it('shows in the group of the tab you were on, with two groups', () => {
    const was = 'board p1@g p2@g p3@h p4@h';
    assert.deepEqual(ends(row(G2), beside('p3', 'p2')), ['board p1@g p2|p3@g p4@h', was]);
    assert.deepEqual(ends(row(G2), beside('p2', 'p3')), ['board p1@g p3|p2@h p4@h', was]);
    assert.deepEqual(ends(row(G2), { kind: 'split', l: 'p2', r: 'p3', home: 'p3' }), ['board p1@g p2|p3@h p4@h', was]);
  });

  it('keeps that group when the sides change, and over a save', () => {
    const r = changeRow(row(G2), P, beside('p2', 'p3'));
    assert.deepEqual(cleanRow(r), r);
    assert.deepEqual(changeRow(r, P, { kind: 'split', l: 'p2', r: 'p3', home: 'p2' }).splits, [{ l: 'p2', r: 'p3', home: 'p3' }]);
    assert.deepEqual(cleanRow({ splits: [{ l: 'p1', r: 'p2', home: 'x' }] }).splits, [{ l: 'p1', r: 'p2' }]);
  });

  it('hides the label of a group whose only tab is in a split outside it', () => {
    const r = changeRow(row({ groups: [group('g', ['p1'])] }), P, beside('p1', 'board'));
    assert.equal(rowStops(openRow(r, P)).some((s) => s.group), false);
    assert.deepEqual(strip(changeRow(r, P, { kind: 'unsplit', id: 'p1' }))[2], 'p1@g');
  });

  it('keeps your side, takes the tab out of its other split, and opens a closed tab', () => {
    const r = row({ splits: [{ l: 'p1', r: 'p2' }, { l: 'p3', r: 'p4' }] });
    assert.deepEqual(changeRow(r, P, beside('p3', 'p2')).splits, [{ l: 'p3', r: 'p2' }]);
    assert.deepEqual(changeRow(r, P, beside('p3', 'p1')).splits, [{ l: 'p1', r: 'p3' }]);
    assert.deepEqual(changeRow(row({ closed: ['board'] }), P, beside('board', 'p1')), row({ splits: [{ l: 'p1', r: 'board' }] }));
  });
});

describe('a closed tab', () => {
  const T = tabs(['p1'], ['a1', 'a2']);
  const close = (id) => ({ kind: 'close', id });
  const open = (id) => ({ kind: 'open', id });

  it('leaves the row and its split, and comes back to its place', () => {
    const r = row({ order: ['terminal', 'a1', 'board', 'a2', 'p1'], splits: [{ l: 'a1', r: 'p1' }] });
    const closed = changeRow(r, T, close('a1'));
    assert.deepEqual([strip(closed, T), openRow(closed, T).closed, closed.splits], [['terminal', 'board', 'a2', 'p1'], ['a1'], []]);
    assert.deepEqual(after(closed, open('a1'), T), ['terminal', 'a1', 'board', 'a2', 'p1']);
    assert.deepEqual(after(changeRow(closed, T, move('p1', 'terminal', false)), open('a1'), T), ['p1', 'terminal', 'a1', 'board', 'a2']);
  });

  it('is the board or an add-on, not the terminal and not a pane', () => {
    for (const id of ['terminal', 'p1', 'a9']) assert.equal(changeRow(row(), T, close(id)), null, id);
    assert.deepEqual(changeRow(row(), T, close('board')).closed, ['board']);
    assert.deepEqual(changeRow(row({ closed: ['a1'] }), T, close('a1')).closed, ['a1'], 'two windows can close it');
    assert.deepEqual(changeRow(row(), T, open('a1')), row());
  });

  it('cannot be moved, and a split brings it back', () => {
    const r = row({ closed: ['a1'] });
    for (const change of [move('a1', 'board', true), move('board', 'a1', true)]) assert.equal(changeRow(r, T, change), null);
    for (const change of [{ kind: 'split', l: 'a1', r: 'p1' }, { kind: 'beside', id: 'p1', beside: 'a1' }]) {
      assert.deepEqual(changeRow(r, T, change), row({ splits: [{ l: 'a1', r: 'p1' }] }), change.kind);
    }
  });

  it('does not count while the add-on is on the rail', () => {
    assert.deepEqual(openRow(row({ closed: ['a1'] }), { ...T, hidden: ['a1'] }).closed, []);
  });

  it('is not the board while nothing else can show', () => {
    const r = row({ closed: ['board', 'a1'] });
    const only = (over) => { const o = openRow(r, { ...tabs([], ['a1']), ...over }); return [o.order, o.closed]; };
    assert.deepEqual(only({ idle: true }), [['terminal', 'board'], ['a1']]);
    assert.deepEqual(only({ hidden: ['terminal'] }), [['board'], ['a1']]);
    assert.equal(changeRow(row(), { ...tabs([], []), idle: true }, close('board')), null);
    assert.deepEqual(only({}), [['terminal'], ['board', 'a1']]);
    assert.deepEqual(openRow(r, { ...T, idle: true }).order, ['terminal', 'a2', 'p1']);
  });
});
