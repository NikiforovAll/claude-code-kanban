const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildSessionMap, findGroupNode, findRows, projectCounts } = require('../lib/session-map');

const s = (id, extra = {}) => ({ id, name: id, project: '/repo', cwd: '/repo', ...extra });
const project = (ref) => ({ type: 'project', ref });
const session = (ref, extra = {}) => ({ type: 'session', ref, ...extra });
const ids = (rows) => rows.map((r) => r.id);

describe('buildSessionMap', () => {
  const groups = [
    { id: 'g', name: 'Work', parent: null, members: [project('/repo'), session('held'), session('lifted', { loose: true }), session('far')] },
    { id: 'h', name: 'Hot', parent: 'g', members: [session('hot')] },
    { id: 'e', name: 'Empty', parent: null, members: [session('ghost')] },
  ];
  const sessions = [
    s('plain', { hasRecentLog: true, peerName: 'plain-peer', gitBranch: 'feature/PROJ-12-logos', taskCount: 5, pending: 1, inProgress: 1 }),
    s('wt', { project: '/repo/.wt/slot2', cwd: '/repo/.wt/slot2', worktree: { repo: '/repo', name: 'slot2' } }),
    s('held'),
    s('lifted'),
    s('far', { project: '/other', cwd: '/other/sub', running: true }),
    s('hot', { project: '/other', cwd: '/other', hasWaitingForUser: true }),
    s('kid', { nest: { parent: 'plain', child: true }, project: '/elsewhere', cwd: '/elsewhere' }),
    s('alone', { project: '/solo', cwd: '/solo', taskCount: 1, inProgress: 1 }),
  ];
  const map = buildSessionMap(groups, sessions);
  const work = map.groups[0];

  it('puts a session held by id in its project block, unless the user lifted it out', () => {
    assert.deepEqual(work.members.map((m) => m.type), ['project', 'session', 'session']);
    assert.deepEqual(ids(work.members[0].sessions), ['plain', 'kid', 'wt', 'held']);
    assert.deepEqual(ids(work.members.slice(1)), ['lifted', 'far']);
  });

  it('shows a nested child after its parent, wherever its own folder is', () => {
    const kid = work.members[0].sessions[1];
    assert.equal(kid.child, true);
    assert.equal(kid.slot, 'elsewhere');
  });

  it('counts active of all sessions over the subtree', () => {
    assert.deepEqual([work.active, work.total], [2, 7]);
    assert.deepEqual([work.groups[0].path, work.groups[0].active, work.groups[0].total], ['Work/Hot', 1, 1]);
  });

  it('gives each row its reach, slot and open tasks', () => {
    const [plain, , wt] = work.members[0].sessions;
    assert.deepEqual([plain.reach, plain.status, plain.slot, plain.tasks], ['live', 'active', 'repo', { open: 2, total: 5 }]);
    assert.deepEqual([wt.reach, wt.slot, wt.worktree], ['stopped', 'slot2', 'slot2']);
    const far = work.members[2];
    assert.deepEqual([far.reach, far.slot], ['unnamed', 'sub']);
  });

  it('lists the rest as ungrouped and hides a group with no session', () => {
    assert.deepEqual(ids(map.ungrouped), ['alone']);
    assert.equal(map.ungrouped[0].status, 'idle', 'a task in progress alone is not activity');
    assert.deepEqual(map.groups.map((g) => g.name), ['Work']);
  });

  it('shows a starting dispatch, and with all a member with no transcript', () => {
    const starting = buildSessionMap(groups, sessions, { starting: new Map([['ghost', { name: 'worker' }]]) });
    assert.deepEqual(starting.groups[1].members, [{ type: 'session', id: 'ghost', name: 'worker', reach: 'starting' }]);
    assert.equal(starting.groups[1].total, 1);
    const all = buildSessionMap(groups, sessions, { all: true });
    assert.deepEqual([all.groups[1].members[0].reach, all.groups[1].total], ['gone', 0]);
  });

  it('finds a group by id, path or name, and says when a name is not unique', () => {
    assert.equal(findGroupNode(map, 'h').group.name, 'Hot');
    assert.equal(findGroupNode(map, 'work/hot').group.id, 'h');
    assert.equal(findGroupNode(map, 'HOT').group.id, 'h');
    assert.match(findGroupNode(map, 'nope').error, /No group matches/);
    const twins = buildSessionMap([
      { id: 'p', name: 'P', parent: null, members: [] },
      { id: 'a', name: 'X', parent: 'p', members: [session('plain')] },
      { id: 'q', name: 'Q', parent: null, members: [] },
      { id: 'b', name: 'x', parent: 'q', members: [session('wt')] },
    ], sessions);
    assert.match(findGroupNode(twins, 'x').error, /matches 2 groups: P\/X, Q\/x/);
    assert.equal(findGroupNode(twins, 'q/X').group.id, 'b');
  });

  it('finds rows by id prefix, name, peer name, branch and slot, with their group', () => {
    assert.deepEqual(findRows(map, 'proj-12').map((r) => [r.id, r.group, r.project]), [['plain', 'Work', '/repo']]);
    assert.deepEqual(ids(findRows(map, 'SLOT2')), ['wt']);
    assert.deepEqual(ids(findRows(map, 'plain-peer')), ['plain']);
    assert.deepEqual(findRows(map, 'alo').map((r) => [r.id, r.group]), [['alone', null]]);
    assert.deepEqual(ids(findRows(map, 'ai')), ['plain'], 'an id matches from its start only');
    const named = { groups: [], ungrouped: ['hub', 'hub-and-rex'].map((name, i) => ({ type: 'session', id: `s${i}`, name })) };
    assert.deepEqual(ids(findRows(named, 'Hub')), ['s0'], 'an exact name wins');
    assert.deepEqual(ids(findRows(named, 'hub-')), ['s1']);
  });

  it('takes the slot from the folder when git keeps an older worktree name', () => {
    const moved = buildSessionMap([], [s('moved', { project: '/w/app-slot1', cwd: '/w/app-slot1', worktree: { repo: '/w/app', name: 'app-slot' } })]);
    assert.deepEqual([moved.ungrouped[0].slot, moved.ungrouped[0].worktree], ['app-slot1', 'app-slot']);
    assert.deepEqual(ids(findRows(moved, 'slot1')), ['moved']);
  });

  it('counts a project block as the map fills it', () => {
    const count = projectCounts(groups, sessions);
    assert.equal(count(groups[0], '/repo'), 4);
    assert.equal(count(groups[1], '/repo'), 0);
  });
});
