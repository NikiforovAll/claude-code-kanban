const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUserGroupStore } = require('../lib/user-groups');
const { stampedJsonFile } = require('../lib/stamped-json-file');
const { httpError } = require('../lib/http-error');

function harness(initial = null) {
  const disk = { data: initial, saves: 0 };
  let n = 0;
  const store = () =>
    createUserGroupStore({
      load: () => disk.data,
      save: (data) => {
        disk.data = JSON.parse(JSON.stringify(data));
        disk.saves++;
      },
      now: () => '2026-10-09T00:00:00.000Z',
      newId: () => `g${++n}`,
    });
  return { disk, store };
}

const status = (fn) => {
  try {
    fn();
  } catch (e) {
    assert.ok(e.status, e.message);
    return e.status;
  }
  assert.fail('expected a GroupError');
};

describe('user groups file errors', () => {
  it('keeps the last good groups and writes nothing while the file cannot be read', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'cck-groups-')), 'groups.json');
    const s = createUserGroupStore(stampedJsonFile(file, (f, data) => writeFileSync(f, JSON.stringify(data))));
    s.create({ name: 'Work' });
    const good = JSON.parse(JSON.stringify(s.state()));
    writeFileSync(file, '{"rev":');
    assert.equal(s.reload(), false);
    assert.deepEqual(s.state(), good);
    assert.equal(status(() => s.create({ name: 'Home' })), 503);
    assert.deepEqual(JSON.parse(JSON.stringify(s.state())), good, 'the refused change is undone in memory');
    assert.equal(readFileSync(file, 'utf8'), '{"rev":');
    writeFileSync(file, JSON.stringify(good));
    s.reload();
    assert.equal(s.create({ name: 'Home' }).rev, 2);
  });

  it('a refused save leaves memory as it was', () => {
    let fail = false;
    const flaky = createUserGroupStore({
      load: () => null,
      save: () => {
        if (fail) throw httpError(503, 'groups.json not saved (EPERM)');
      },
      newId: () => 'g1',
    });
    flaky.create({ name: 'Work' });
    const before = JSON.parse(JSON.stringify(flaky.state()));
    fail = true;
    assert.equal(status(() => flaky.update('g1', { name: 'Home' })), 503);
    assert.equal(status(() => flaky.place('g1', { type: 'project', ref: '/p' })), 503);
    assert.deepEqual(flaky.state(), before);
  });
});

describe('user groups', () => {
  it('creates, renames and survives a restart', () => {
    const { disk, store } = harness();
    const s = store();
    const out = s.create({ name: 'Work' });
    assert.equal(out.group, 'g1');
    assert.equal(out.rev, 1);
    s.update('g1', { name: '  Home ' });
    const again = store().state();
    assert.equal(again.rev, 2);
    assert.deepEqual(again.groups, [{ id: 'g1', name: 'Home', parent: null, members: [] }]);
    assert.equal(disk.saves, 2);
  });

  it('nests and moves groups, and refuses a cycle', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    s.create({ id: 'b', name: 'B', parent: 'a' });
    s.create({ id: 'c', name: 'C', parent: 'b' });
    assert.equal(status(() => s.update('a', { parent: 'c' })), 400);
    assert.equal(status(() => s.update('a', { parent: 'a' })), 400);
    assert.equal(status(() => s.create({ name: 'x', parent: 'nope' })), 400);
    s.update('c', { parent: null, before: 'a' });
    assert.deepEqual(
      s.state().groups.map((g) => [g.id, g.parent]),
      [['c', null], ['a', null], ['b', 'a']],
    );
  });

  it('lifts children to the parent of a deleted group', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    s.create({ id: 'b', name: 'B', parent: 'a' });
    s.create({ id: 'c', name: 'C', parent: 'b' });
    s.remove('b');
    assert.deepEqual(s.state().groups.map((g) => [g.id, g.parent]), [['a', null], ['c', 'a']]);
    assert.equal(status(() => s.remove('b')), 404);
  });

  it('places a member in one group only, in order, and drops superseded sessions', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    s.create({ id: 'b', name: 'B' });
    s.place('a', { type: 'session', ref: 's1' });
    s.place('a', { type: 'session', ref: 's2', loose: true });
    s.place('a', { type: 'session', ref: 's2', loose: true, before: { type: 'session', ref: 's1' } });
    assert.deepEqual(s.state().groups[0].members, [{ type: 'session', ref: 's2', loose: true }, { type: 'session', ref: 's1' }]);
    s.place('b', { type: 'session', ref: 's1', under: 'C:/p' });
    s.place('b', { type: 'project', ref: 'C:/q', supersede: ['s2'] });
    const [a, b] = s.state().groups;
    assert.deepEqual(a.members, []);
    assert.deepEqual(b.members, [{ type: 'session', ref: 's1', under: 'C:/p' }, { type: 'project', ref: 'C:/q' }]);
    assert.equal(status(() => s.place('a', { type: 'task', ref: 'x' })), 400);
  });

  it('ungroups a session', () => {
    const s = harness().store();
    s.create({ id: 'a', members: [{ type: 'session', ref: 's1' }] });
    s.ungroup({ type: 'session', ref: 's1' });
    assert.deepEqual(s.state().groups[0].members, []);
  });

  it('joins a dispatched session to a group, and marks only the groups it made transient', () => {
    const { store } = harness();
    const s = store();
    s.create({ id: 'a', name: 'Work', members: [{ type: 'session', ref: 's9' }] });
    const kept = s.joinDispatch('work', 's1');
    assert.deepEqual([kept.group, kept.transient], ['a', false]);
    const made = s.joinDispatch('work/swarm-1', 's2');
    assert.deepEqual([made.path, made.transient], ['Work/swarm-1', true]);
    const deep = s.joinDispatch('ops/api', 's1');
    assert.deepEqual(s.state().groups.map((g) => [g.name, !!g.transient, g.members.map((m) => m.ref)]), [
      ['Work', false, ['s9']],
      ['swarm-1', true, ['s2']],
      ['ops', true, []],
      ['api', true, ['s1']],
    ]);
    assert.equal(s.joinDispatch(deep.group, 's3').group, deep.group, 'takes a group id');
    assert.equal(store().state().groups.find((g) => g.name === 'api').transient, true, 'the flag is saved');
    assert.equal(status(() => s.joinDispatch('x', '')), 400);
  });

  it('marks the groups that create --transient makes, and a rename clears the flag', () => {
    const s = harness().store();
    s.createPath('ops');
    s.createPath('ops/swarm-1', true);
    assert.deepEqual(s.state().groups.map((g) => [g.name, !!g.transient]), [['ops', false], ['swarm-1', true]]);
    assert.equal(status(() => s.rename('ops/swarm-1', ' ')), 400);
    assert.equal(s.state().groups[1].transient, true, 'a refused rename keeps the flag');
    s.rename('ops/swarm-1', 'swarm-2');
    assert.equal(s.state().groups[1].transient, undefined);
  });

  it('imports the board groups once and keeps members the server holds', () => {
    const { store } = harness();
    const s = store();
    s.create({ id: 'srv', name: 'Server', members: [{ type: 'session', ref: 's1' }] });
    const local = {
      version: 1,
      groups: [
        { id: 'g_x', name: 'Local', members: [{ type: 'session', ref: 's1' }, { type: 'project', ref: 'C:/p' }, { type: 'bad' }] },
        { id: 'srv', name: 'Clash', members: [] },
      ],
    };
    const out = s.importLocal(local);
    assert.equal(out.groupsMigratedAt, '2026-10-09T00:00:00.000Z');
    assert.deepEqual(
      out.groups.map((g) => [g.id, g.name, g.members.map((m) => m.ref)]),
      [['srv', 'Server', ['s1']], ['g_x', 'Local', ['C:/p']], ['g1', 'Clash', []]],
    );
    assert.equal(out.imported, true);
    const again = store().importLocal(local);
    assert.equal(again.imported, false);
    assert.equal(again.rev, out.rev);
  });

  it('keeps a member in the first group that lists it', () => {
    const s = harness().store();
    const out = s.replace({
      rev: 0,
      groups: [
        { id: 'a', members: [{ type: 'session', ref: 's1' }] },
        { id: 'b', members: [{ type: 'session', ref: 's1' }, { type: 'session', ref: 's2' }] },
      ],
    });
    assert.deepEqual(out.groups.map((g) => g.members.map((m) => m.ref)), [['s1'], ['s2']]);
  });

  it('strips control characters from names and caps groups with 422', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'two\nlines' });
    assert.equal(s.state().groups[0].name, 'two lines');
    for (let i = 1; i < 1000; i++) s.create({ name: `g${i}` });
    assert.equal(status(() => s.create({ name: 'over' })), 422);
  });

  it('replaces the whole document only at the current rev', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    const out = s.replace({ rev: 1, groups: [{ id: 'b', name: 'B', parent: null, members: [] }, { id: 'c', name: 'C', parent: 'b', transient: true }] });
    assert.equal(out.rev, 2);
    assert.deepEqual(out.groups.map((g) => [g.id, g.parent, g.transient]), [['b', null, undefined], ['c', 'b', true]]);
    assert.equal(status(() => s.replace({ rev: 1, groups: [] })), 409);
    assert.equal(s.state().groups.length, 2);
  });

  it('changes nothing when an update fails', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    assert.equal(status(() => s.update('a', { name: 'New', before: 'missing' })), 400);
    assert.equal(status(() => s.update('a', { name: 'New', parent: 'missing' })), 400);
    assert.deepEqual([s.state().rev, s.state().groups[0].name], [1, 'A']);
  });

  it('reloads a write made by another board', () => {
    const { disk, store } = harness();
    const a = store();
    const b = store();
    a.create({ id: 'x', name: 'X' });
    assert.equal(b.reload(), true);
    assert.deepEqual(b.state().groups.map((g) => g.id), ['x']);
    b.create({ id: 'y', name: 'Y' });
    assert.deepEqual(disk.data.groups.map((g) => g.id), ['x', 'y']);
    assert.equal(disk.data.rev, 2);
  });

  it('groups a session by group name or id, and ungroups it', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'Auth Work' });
    s.create({ id: 'b', name: 'B' });
    const moved = s.groupSession('s1', { group: 'auth work' });
    assert.deepEqual([moved.group, moved.name, moved.created, moved.left], ['a', 'Auth Work', false, null]);
    const again = s.groupSession('s1', { group: 'b' });
    assert.equal(again.left, 'Auth Work');
    assert.deepEqual(again.groups.map((g) => g.members.map((m) => m.ref)), [[], ['s1']]);
    const out = s.groupSession('s1', { group: null });
    assert.deepEqual([out.group, out.left], [null, 'B']);
    assert.deepEqual(out.groups.map((g) => g.members.length), [0, 0]);
  });

  it('refuses an unknown or ambiguous group name unless asked to create it', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'Dup' });
    s.create({ id: 'b', name: 'dup', parent: 'a' });
    assert.equal(status(() => s.groupSession('s1', { group: 'Dup' })), 400);
    assert.equal(status(() => s.groupSession('s1', { group: 'Nope' })), 404);
    assert.equal(status(() => s.groupSession('s1', { group: ' ' })), 400);
    assert.equal(s.state().rev, 2);
    const made = s.groupSession('s1', { group: 'Nope', create: true });
    assert.deepEqual([made.created, made.name, made.rev], [true, 'Nope', 3]);
    assert.deepEqual(made.groups.at(-1).members, [{ type: 'session', ref: 's1' }]);
  });

  it('keeps the names in one parent unique, ignoring case', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'Ops' });
    s.create({ id: 'b', name: 'Web' });
    s.create({ id: 'c', name: 'ops', parent: 'b' });
    assert.equal(status(() => s.create({ name: 'OPS' })), 400);
    assert.equal(status(() => s.rename('Web', 'ops')), 400);
    assert.equal(status(() => s.update('c', { parent: null })), 400);
    assert.equal(status(() => s.update('a', { parent: 'b' })), 400);
    assert.equal(s.state().rev, 3, 'a refused change saves nothing');
    s.rename('Web', 'web');
    s.update('a', { name: 'OPS' });
    s.create({ id: 'g' });
    s.create({ id: 'h', name: 'Group 5' });
    assert.deepEqual(
      s.state().groups.map((g) => g.name),
      ['OPS', 'web', 'ops', 'Group 4', 'Group 5'],
    );
    s.create({ id: 'i' });
    assert.equal(s.state().groups.at(-1).name, 'Group 6');
    s.update('h', { name: 'Group 7' });
    s.create({ id: 'j' });
    assert.equal(s.state().groups.at(-1).name, 'Group 7 2');
    const peer = s.groupSession('s2', { peer: { ref: 's1', name: 'web' }, create: true });
    assert.equal(peer.name, 'web 2');
    s.remove('b');
    assert.deepEqual(
      s.state().groups.filter((g) => !g.parent).map((g) => g.name).slice(0, 2),
      ['OPS', 'ops 2'],
      'a lifted child takes a free name',
    );
  });

  it('finds a group by path from the top, and makes the missing steps', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'Auth-Refactor' });
    s.create({ id: 'x', name: 'swarm-1' });
    assert.equal(status(() => s.groupSession('s1', { group: 'auth-refactor/swarm-1' })), 404);
    assert.equal(status(() => s.groupSession('s1', { group: 'auth-refactor//x' })), 400);
    assert.equal(s.state().rev, 2);
    const made = s.groupSession('s1', { group: 'auth-refactor/swarm-1', create: true });
    assert.deepEqual([made.created, made.name, made.path], [true, 'swarm-1', 'Auth-Refactor/swarm-1']);
    const child = made.groups.find((g) => g.id === made.group);
    assert.equal(child.parent, 'a');
    const again = s.groupSession('s2', { group: 'auth-refactor/swarm-1' });
    assert.deepEqual([again.group, again.created], [made.group, false]);
    const deep = s.groupSession('s3', { group: 'new/one/two', create: true });
    assert.equal(deep.path, 'new/one/two');
    assert.equal(s.state().groups.length, 6);
  });

  it('creates a group by path and refuses one that exists', () => {
    const s = harness().store();
    const made = s.createPath('ops/swarm-1');
    assert.deepEqual([made.name, made.path, made.rev], ['swarm-1', 'ops/swarm-1', 1]);
    assert.equal(s.state().groups.length, 2);
    assert.equal(status(() => s.createPath('OPS/swarm-1')), 400);
    assert.equal(status(() => s.createPath('ops')), 400);
  });

  it('renames a group by name or path and keeps its place', () => {
    const s = harness().store();
    s.createPath('ops/swarm-1');
    const byPath = s.rename('ops/swarm-1', 'swarm-2');
    assert.deepEqual([byPath.name, byPath.path], ['swarm-2', 'ops/swarm-2']);
    const byName = s.rename('OPS', 'infra');
    assert.equal(byName.path, 'infra');
    assert.equal(s.state().groups.find((g) => g.name === 'swarm-2').parent, byName.group);
  });

  it('removes a group by key, ungroups its members and lifts its children', () => {
    const s = harness().store();
    s.createPath('ops/swarm-1');
    s.groupSession('s1', { group: 'ops' });
    const out = s.removeByKey('ops');
    assert.deepEqual([out.removed.name, out.removed.path, out.ungrouped], ['ops', 'ops', 1]);
    assert.deepEqual(s.state().groups.map((g) => [g.name, g.parent]), [['swarm-1', null]]);
  });

  it('prunes empty groups from the bottom up and counts gone sessions as empty', () => {
    const s = harness().store();
    s.createPath('a/b/c');
    s.createPath('keep/empty');
    s.groupSession('gone', { group: 'a/b' });
    s.groupSession('live', { group: 'keep' });
    const isLive = (m) => m.ref !== 'gone';
    const rev = s.state().rev;
    const dry = s.prune({ dryRun: true, isLive });
    assert.deepEqual(dry.removed.map((g) => g.path).sort(), ['a', 'a/b', 'a/b/c', 'keep/empty']);
    assert.equal(s.state().rev, rev);
    const out = s.prune({ isLive });
    assert.deepEqual(s.state().groups.map((g) => g.name), ['keep']);
    assert.equal(out.rev, rev + 1);
    assert.deepEqual(s.prune({ isLive }).removed, []);
    assert.equal(s.state().rev, rev + 1);
  });

  it('expires dead session members and only the groups it empties', () => {
    const { disk, store } = harness();
    const s = store();
    s.createPath('swarms/run1');
    s.createPath('mine/empty');
    s.groupSession('gone1', { group: 'swarms/run1' });
    s.groupSession('gone2', { group: 'swarms' });
    s.place(s.state().groups[0].id, { type: 'project', ref: '/p' });
    s.groupSession('live', { group: 'mine' });
    s.groupSession('gone3', { group: 'mine' });
    const isDead = (m) => m.ref.startsWith('gone');
    const out = s.expire(isDead);
    assert.deepEqual([out.members, out.groups], [3, 1]);
    assert.deepEqual(s.state().groups.map((g) => g.name), ['swarms', 'mine', 'empty']);
    assert.deepEqual(s.state().groups[0].members, [{ type: 'project', ref: '/p' }]);
    const saves = disk.saves;
    assert.deepEqual(s.expire(isDead).members, 0);
    assert.equal(disk.saves, saves);
  });

  it('expire removes a parent it empties along with its children', () => {
    const s = harness().store();
    s.createPath('a/b');
    s.groupSession('x', { group: 'a' });
    s.groupSession('y', { group: 'a/b' });
    assert.equal(s.expire(() => true).groups, 2);
    assert.deepEqual(s.state().groups, []);
  });

  it('cleans hidden sessions in a group and the groups under it, and keeps the groups', () => {
    const s = harness().store();
    s.createPath('a/b');
    s.createPath('c');
    s.groupSession('h1', { group: 'a' });
    s.groupSession('h2', { group: 'a/b' });
    s.groupSession('h3', { group: 'c' });
    s.groupSession('v', { group: 'a' });
    const isVisible = (m) => m.ref === 'v';
    const a = s.state().groups.find((g) => g.name === 'a').id;
    const rev = s.state().rev;
    const dry = s.clean({ group: a, dryRun: true, isVisible });
    assert.deepEqual(dry.groups.map((g) => [g.path, g.members, g.hidden]), [['a', 2, 1], ['a/b', 1, 1], ['c', 1, 1]]);
    assert.equal(dry.dropped, 2);
    assert.equal(s.state().rev, rev);
    const done = s.clean({ group: a, isVisible });
    assert.equal(done.dropped, 2);
    assert.deepEqual(done.groups.map((g) => g.hidden), [0, 0, 1]);
    assert.deepEqual(s.state().groups.map((g) => [g.name, g.members.map((m) => m.ref)]), [['a', ['v']], ['b', []], ['c', ['h3']]]);
    assert.equal(s.clean({ isVisible }).dropped, 1);
    assert.equal(s.state().groups.length, 3);
    assert.equal(status(() => s.clean({ group: 'nope', isVisible })), 404);
  });

  it('keeps a parent session inside the group and drops it on a move out', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A' });
    s.create({ id: 'b', name: 'B' });
    assert.equal(status(() => s.groupSession('s1', { group: 'a', parent: 's1' })), 400);
    s.groupSession('s1', { group: 'a', parent: 'lead' });
    s.place('a', { type: 'session', ref: 's1', loose: true });
    assert.deepEqual(s.state().groups[0].members, [{ type: 'session', ref: 's1', loose: true, parent: 'lead' }]);
    s.groupSession('s1', { group: 'b' });
    assert.deepEqual(s.state().groups[1].members, [{ type: 'session', ref: 's1' }]);
    s.groupSession('s1', { group: 'b', parent: 'lead' });
    s.groupSession('s1', { group: 'b', parent: null });
    assert.deepEqual(s.state().groups[1].members, [{ type: 'session', ref: 's1' }]);
  });

  it('puts a session in the group another session shows in', () => {
    const s = harness().store();
    s.create({ id: 'a', name: 'A', members: [{ type: 'session', ref: 'p1' }] });
    s.create({ id: 'b', name: 'B', members: [{ type: 'project', ref: 'C:/repo' }] });
    assert.equal(s.groupSession('s1', { peer: { ref: 'p1', project: 'C:/repo' } }).group, 'a');
    assert.equal(s.groupSession('s1', { peer: { ref: 'p2', project: 'C:/repo' } }).group, 'b');
    assert.equal(status(() => s.groupSession('s1', { peer: { ref: 'p4' } })), 404);
    assert.equal(status(() => s.groupSession('s1', { peer: { ref: 's1' } })), 400);
    const made = s.groupSession('s1', { peer: { ref: 'p4', name: 'Fix login' }, create: true });
    assert.deepEqual([made.created, made.name], [true, 'Fix login']);
    assert.deepEqual(made.groups.at(-1).members.map((m) => m.ref), ['p4', 's1']);
  });

  it('keeps a bare group only while it holds one project and no group', () => {
    const { store } = harness();
    const s = store();
    const bare = (id, refs) => ({ id, name: id === 'p' ? 'api' : id, bare: true, members: refs.map((ref) => ({ type: 'project', ref })) });
    s.replace({ rev: 0, groups: [bare('p', ['C:/api']), bare('two', ['C:/a', 'C:/b']), bare('none', []), { id: 'g', name: 'Api', members: [] }] });
    const flags = () => store().state().groups.map((g) => [g.id, !!g.bare]);
    assert.deepEqual(flags(), [['p', true], ['two', false], ['g', false]]);
    assert.equal(s.groupSession('s1', { group: 'api' }).group, 'g');
    s.update('p', { parent: 'g' });
    s.place('g', { type: 'project', ref: 'C:/api' });
    assert.deepEqual(flags(), [['two', false], ['g', false]]);
  });

  it('gives a bare group that takes a second project a name of its own', () => {
    const { store } = harness();
    const s = store();
    const project = (ref) => ({ type: 'project', ref });
    s.replace({ rev: 0, groups: [{ id: 'g', name: 'Api', members: [] }, { id: 'p', name: 'api', bare: true, members: [project('C:/api')] }] });
    assert.throws(() => s.groupSession('s1', { group: 'none' }), /\(groups: Api\)/);
    s.place('p', project('C:/web'));
    assert.deepEqual(s.state().groups.map((g) => [g.name, !!g.bare]), [['Api', false], ['api 2', false]]);
  });

  it('drops malformed data on load', () => {
    const { store } = harness({
      rev: 4,
      groups: [
        { id: 'a', name: '', parent: 'b', members: [{ type: 'session', ref: 's' }, { type: 'session', ref: 's' }] },
        { id: 'b', name: 'B', parent: 'a' },
        { id: 'bad id' },
        { id: 'c', name: 'C', parent: 'missing' },
      ],
    });
    const st = store().state();
    assert.equal(st.rev, 4);
    assert.equal(st.groupsMigratedAt, null);
    assert.deepEqual(
      st.groups.map((g) => [g.id, g.name, g.parent, g.members.length]),
      [['a', 'Group', null, 1], ['b', 'B', 'a', 0], ['c', 'C', null, 0]],
    );
  });
});
