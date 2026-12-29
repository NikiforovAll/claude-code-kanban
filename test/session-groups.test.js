const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const vm = require('vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

const groupTree = require('../public/group-tree');

const { sgHostOf } = vm.runInNewContext(`${fn('sgHostOf')}\n({ sgHostOf })`, {
  groupTree,
  placementOf: (s) => s,
});

describe('sgHostOf', () => {
  const session = { id: 's1', project: 'C:/repo/.claude/worktrees/w' };

  it('gives the project block a user group holds the session under', () => {
    const group = {
      id: 'g1',
      members: [
        { type: 'project', ref: 'C:/repo' },
        { type: 'session', ref: 's1', under: 'C:/repo' },
      ],
    };
    assert.equal(sgHostOf(group, session), 'C:/repo');
  });
});

describe('sgDefaultFolder', () => {
  const group = { id: 'g1', members: [{ type: 'project', ref: 'C:/api' }] };
  const folderOf = (sessions, g = group) =>
    vm.runInNewContext(`${fn('sgDefaultFolder')}\nsgDefaultFolder(group)`, {
      sessions,
      group: g,
      sgGroupForSession: (s) => (s.inGroup ? g : null),
      sessionProjectKey: require('../public/project-match.js').sessionProjectKey,
    });

  it('gives the folder of the most recent session of the group', () => {
    const sessions = [
      { id: 'a', inGroup: true, project: 'C:/api', modifiedAt: '2026-01-01' },
      { id: 'b', inGroup: true, project: 'C:/web', modifiedAt: '2026-01-03' },
      { id: 'c', inGroup: false, project: 'C:/other', modifiedAt: '2026-01-09' },
      { id: 'p', inGroup: true, placeholder: true, project: 'C:/new', modifiedAt: '2026-01-10' },
    ];
    assert.equal(folderOf(sessions), 'C:/web');
  });

  it('gives the repo of a worktree session', () => {
    const sessions = [
      { id: 'a', inGroup: true, project: 'C:/api/.claude/worktrees/w', worktree: { repo: 'C:/api' }, modifiedAt: '1' },
    ];
    assert.equal(folderOf(sessions), 'C:/api');
  });

  it('falls back to the first project of the group, then to nothing', () => {
    assert.equal(folderOf([]), 'C:/api');
    assert.equal(folderOf([], { id: 'g2', members: [] }), null);
  });
});

describe('expandActiveGroups', () => {
  function setup() {
    const ctx = {
      sessions: [],
      calls: [],
      persisted: 0,
      console: { error() {} },
      isSessionActive: () => true,
      persistCollapsedGroups() {
        ctx.persisted++;
      },
      uncollapseFor(s) {
        ctx.calls.push(s.id);
        if (s.id === 'bad') throw new Error('boom');
        return true;
      },
    };
    vm.runInNewContext(`let prevActiveSessionIds = null;\n${fn('expandActiveGroups')}\nthis.expandActiveGroups = expandActiveGroups;`, ctx);
    return ctx;
  }

  it('skips a session whose uncollapse throws and does not retry it on the next render', () => {
    const ctx = setup();
    ctx.expandActiveGroups({ onlyNew: true });
    ctx.sessions = [{ id: 'bad' }, { id: 'good' }];
    assert.doesNotThrow(() => ctx.expandActiveGroups({ onlyNew: true }));
    assert.deepEqual(ctx.calls, ['bad', 'good']);
    assert.equal(ctx.persisted, 1);
    ctx.expandActiveGroups({ onlyNew: true });
    assert.deepEqual(ctx.calls, ['bad', 'good']);
  });
});

describe('sgSweepTransient', () => {
  const sweep = (groups, { shown = [], running = [], specs = [], dismissed = [], ...state } = {}) => {
    const ctx = {
      sgRev: 1,
      sessionGroups: groups,
      zenGroup: null,
      zenProject: null,
      zenMode: false,
      sessionFilter: 'active',
      sessionsHasMore: false,
      searchQuery: '',
      activityFilter: new Set(),
      filterProject: '',
      getFilteredSessions: () => shown.map((id) => ({ id })),
      dismissedSessionIds: new Set(dismissed),
      runningTerminals: new Set(running),
      dispatchSpecs: new Map(specs.map((id) => [id, {}])),
      collapsedProjectGroups: new Set(['user-group:t1']),
      sgKey: (id) => `user-group:${id}`,
      persisted: 0,
      persistSessionGroups() { ctx.persisted++; },
      collapsedSaved: 0,
      persistCollapsedGroups() { ctx.collapsedSaved++; },
      groupTree: require('../public/group-tree'),
      ...state,
    };
    vm.runInNewContext(`${fn('sgListFiltered')}\n${fn('sgSweepTransient')}\nsgSweepTransient()`, ctx);
    return ctx;
  };
  const member = (ref) => ({ type: 'session', ref });

  it('deletes a transient group the Active view shows none of, and drops its collapse key', () => {
    const ctx = sweep([
      { id: 't1', parent: null, transient: true, members: [member('a')] },
      { id: 'u1', parent: null, members: [] },
    ]);
    assert.deepEqual(ctx.sessionGroups.map((g) => g.id), ['u1']);
    assert.equal(ctx.collapsedProjectGroups.size, 0);
    assert.equal(ctx.collapsedSaved, 1);
    assert.equal(ctx.persisted, 1);
  });

  it('keeps one with a shown, running or starting session, but not a dismissed one', () => {
    const groups = () => [
      { id: 'shown', parent: null, transient: true, members: [member('a')] },
      { id: 'running', parent: null, transient: true, members: [member('b')] },
      { id: 'starting', parent: null, transient: true, members: [member('c')] },
      { id: 'dismissed', parent: null, transient: true, members: [member('d')] },
    ];
    const ctx = sweep(groups(), { shown: ['a'], running: ['b', 'd'], specs: ['c'], dismissed: ['d'] });
    assert.deepEqual(ctx.sessionGroups.map((g) => g.id), ['shown', 'running', 'starting']);
  });

  it('keeps a transient parent while a child stays, and deletes both when the child goes', () => {
    const tree = () => [
      { id: 'p', parent: null, transient: true, members: [] },
      { id: 'c', parent: 'p', transient: true, members: [member('a')] },
      { id: 'k', parent: 'p', members: [] },
    ];
    assert.deepEqual(sweep(tree()).sessionGroups.map((g) => g.id), ['p', 'k'], 'a kept child holds its parent');
    const all = tree().filter((g) => g.id !== 'k');
    assert.deepEqual(sweep(all).sessionGroups.map((g) => g.id), []);
    assert.deepEqual(sweep(tree().filter((g) => g.id !== 'k'), { shown: ['a'] }).sessionGroups.map((g) => g.id), ['p', 'c']);
  });

  it('does nothing on a list that cannot prove a session left', () => {
    const one = () => [{ id: 't1', parent: null, transient: true, members: [member('a')] }];
    for (const state of [{ sessionsHasMore: true }, { searchQuery: 'x' }, { sessionFilter: 'all' }, { filterProject: '/p' }, { sgRev: null }, { zenMode: true }, { zenProject: '/p' }]) {
      const ctx = sweep(one(), state);
      assert.equal(ctx.sessionGroups.length, 1, JSON.stringify(state));
      assert.equal(ctx.persisted, 0);
    }
    assert.equal(sweep(one(), { filterProject: '__recent__' }).sessionGroups.length, 0, 'Recent is the full list');
  });
});

describe('project zen scope', () => {
  const ctx = vm.createContext({
    zenGroup: null,
    zenProject: '/p',
    childAnchors: new Map(),
    sessionGroups: [{ id: 'g1', members: [{ type: 'session', ref: 'grouped' }] }],
    groupTree,
    sessionProjectKey: (s) => s.project,
    placementOf: (s) => ctx.childAnchors.get(s.id) ?? s,
  });
  vm.runInContext(
    ['sgGroupOf', 'sgGroupForSession', 'sgHostOf', 'computeChildAnchors', 'inZenScope'].map(fn).join('\n'),
    ctx,
  );
  const nest = (parent) => ({ parent, child: true });
  const list = [
    { id: 'parent', project: '/p' },
    { id: 'child', project: '/p/_scratch/x', nest: nest('parent') },
    { id: 'grouped', project: '/p' },
    { id: 'grouped-child', project: '/p', nest: nest('grouped') },
    { id: 'other', project: '/q' },
    { id: 'other-child', project: '/p', nest: nest('other') },
  ];

  it('holds what the project block holds: children go with their parent, grouped sessions stay out', () => {
    ctx.list = list;
    ctx.childAnchors = vm.runInContext('computeChildAnchors(list)', ctx);
    const ids = vm.runInContext('list.filter(inZenScope).map((s) => s.id)', ctx);
    assert.deepEqual([...ids], ['parent', 'child']);
  });

  it('follows the group a project sits in, with its under and loose sessions', () => {
    ctx.sessionGroups = [
      {
        id: 'g2',
        members: [
          { type: 'project', ref: '/p' },
          { type: 'session', ref: 'moved-in', under: '/p' },
          { type: 'session', ref: 'loose', loose: true },
        ],
      },
    ];
    ctx.childAnchors = new Map();
    ctx.list = [
      { id: 'own', project: '/p' },
      { id: 'moved-in', project: '/q' },
      { id: 'loose', project: '/p' },
    ];
    const ids = vm.runInContext('list.filter(inZenScope).map((s) => s.id)', ctx);
    assert.deepEqual([...ids], ['own', 'moved-in']);
  });
});

describe('nested zen', () => {
  const make = (state = {}) => {
    const ctx = vm.createContext({
      zenMode: false,
      zenGroup: null,
      zenProject: null,
      focusZone: 'sidebar',
      selected: null,
      fetches: 0,
      ZEN_KEY: 'zenMode',
      ZEN_SCOPE_KEY: 'zenScope',
      store: { setItem() {}, writeJson() {}, removeItem() {} },
      document: { body: { classList: { contains: () => false } } },
      sessionsList: { querySelector: () => ctx.selected },
      sgDragPayload: (el) => el,
      sgGroupById: (id) => ({ id }),
      sgKey: (id) => id,
      setZenPeek() {},
      renderZenState() {},
      closeFilterMenu() {},
      renderSessions() {},
      fetchSessions() {
        ctx.fetches++;
      },
      sessions: [{ id: 'in' }, { id: 'out' }],
      inZenScope: (s) => s.id === 'in',
      hidden: false,
      reveals: 0,
      sidebarHidden: () => ctx.hidden,
      leaveTerminalPane() {
        ctx.reveals++;
        ctx.hidden = false;
      },
      ...state,
    });
    vm.runInContext(['toggleZenMode', 'revealZen', 'applyZen', 'setZenScope', 'leaveZenScopeFor'].map(fn).join('\n'), ctx);
    return ctx;
  };
  const is = (ctx, zenMode, zenGroup = null, zenProject = null) =>
    assert.deepEqual({ zenMode: ctx.zenMode, zenGroup: ctx.zenGroup, zenProject: ctx.zenProject }, { zenMode, zenGroup, zenProject });
  const header = { kind: 'group', ref: 'g' };

  it('opens session zen inside group zen and goes back to the group', () => {
    const ctx = make({ selected: header });
    ctx.toggleZenMode();
    is(ctx, false, 'g');
    ctx.selected = { kind: 'session', ref: 'in' };
    ctx.toggleZenMode();
    is(ctx, true, 'g');
    ctx.fetches = 0;
    ctx.toggleZenMode();
    is(ctx, false, 'g');
    assert.equal(ctx.fetches, 0, 'the scope did not change, so its page is still loaded');
  });

  it('leaves group zen with the cursor on its header, and nests with it on another group', () => {
    const ctx = make({ zenGroup: 'g', selected: header });
    ctx.toggleZenMode();
    is(ctx, false);
    const other = make({ zenGroup: 'g', selected: { kind: 'group', ref: 'h' } });
    other.toggleZenMode();
    is(other, true, 'g');
    const unfocused = make({ zenGroup: 'g', selected: header, focusZone: 'board' });
    unfocused.toggleZenMode();
    is(unfocused, true, 'g');
  });

  it('nests in project zen too, and its header leaves it', () => {
    const ctx = make({ zenProject: '/p' });
    ctx.toggleZenMode();
    is(ctx, true, null, '/p');
    ctx.toggleZenMode();
    is(ctx, false, null, '/p');
    ctx.selected = { kind: 'project', ref: '/p' };
    ctx.toggleZenMode();
    is(ctx, false);
  });

  it('the button leaves every level at once', () => {
    const ctx = make({ zenMode: true, zenGroup: 'g' });
    ctx.toggleZenMode({ all: true });
    is(ctx, false);
    assert.equal(ctx.fetches, 1);
    ctx.toggleZenMode({ all: true });
    is(ctx, true);
  });

  it('shows a hidden sidebar in zen, and leaves zen on the next press', () => {
    const ctx = make({ hidden: true, focusZone: 'board' });
    ctx.toggleZenMode();
    is(ctx, true);
    assert.equal(ctx.reveals, 1);
    ctx.toggleZenMode();
    is(ctx, false);
    assert.equal(ctx.reveals, 1);
  });

  it('keeps the zen that is on when it shows a hidden sidebar', () => {
    for (const state of [{ zenMode: true }, { zenGroup: 'g' }, { zenProject: '/p' }]) {
      const ctx = make({ hidden: true, focusZone: 'board', ...state });
      ctx.toggleZenMode();
      is(ctx, !!state.zenMode, state.zenGroup, state.zenProject);
      assert.equal(ctx.reveals, 1);
    }
  });

  it('the button does not open a hidden sidebar', () => {
    const ctx = make({ hidden: true, zenMode: true });
    ctx.toggleZenMode({ all: true });
    is(ctx, false);
    assert.equal(ctx.reveals, 0);
  });

  it('session zen from the full list goes back to the full list', () => {
    const ctx = make();
    ctx.toggleZenMode();
    is(ctx, true);
    ctx.fetches = 0;
    ctx.toggleZenMode();
    is(ctx, false);
    assert.equal(ctx.fetches, 0);
  });

  it('opening a session outside the scope drops the scope, keeps session zen and fetches the new page', () => {
    const ctx = make({ zenMode: true, zenGroup: 'g' });
    ctx.leaveZenScopeFor('in');
    is(ctx, true, 'g');
    ctx.leaveZenScopeFor('out');
    is(ctx, true);
    assert.equal(ctx.fetches, 1);
    ctx.toggleZenMode();
    is(ctx, false);
  });

  it('opening a session outside group zen leaves zen', () => {
    const ctx = make({ zenGroup: 'g' });
    ctx.leaveZenScopeFor('out');
    is(ctx, false);
    assert.equal(ctx.fetches, 1);
  });
});

describe('group tree', () => {
  const body = (name) => new RegExp(`^function ${name}\\(.*\\) \\{\\n[\\s\\S]*?^\\}`, 'm').exec(src)[0];
  const names = [
    'sgGroupById',
    'sgSubtreeIds',
    'sgPathOf',
    'sgCreateGroup',
    'sgReveal',
    'uncollapseFor',
    'sgLevelsBelow',
    'sgCanNest',
    'sgFindPath',
    'sgEnsurePath',
    'sgTreeRows',
    'sgMoveGroup',
    'sgAncestors',
    'sgSiblings',
    'sgParsePath',
    'sgSiblingNamed',
    'sgMoveProblem',
    'sgSearchGroupIds',
    'sgPickerRows',
    'fuzzyMatch',
    'sgGroupAround',
    'sgGroupOf',
    'sgBareOf',
    'sgMembersUnder',
    'sgEnsureBare',
    'sgLiftProjects',
    'sgDetach',
    'sgKeep',
    'sgAssign',
    'sgLevelOf',
    'sgPlaceBlock',
    'sgReorderProject',
    'insertNear',
  ];
  const tree = (groups) => {
    const ctx = vm.createContext({ saves: 0, groupTree });
    vm.runInContext(
      `let nextId = 0;
      const sgNewId = () => 'n' + ++nextId;
      const pathBasename = (p) => p.split('/').pop();
      const sessions = [{ id: 's1', project: 'C:/api' }, { id: 's2', project: 'C:/web' }];
      const sessionProjectKey = (s) => s?.project ?? null;
      const sgMemberOf = (group, type, ref) => group?.members.find((m) => m.type === type && m.ref === ref);
      let sessionGroups = ${JSON.stringify(groups.map((g) => ({ members: [], parent: null, ...g })))};
      const SG_MAX_DEPTH = 8;
      const SG_PICKER_MAX_ROWS = 50;
      const SECTION_GROUPS = '__section_groups__';
      const placementOf = (s) => s;
      const sgGroupForSession = (s) => groupTree.sessionGroup(sessionGroups, s);
      const sgHostOf = (g, s) => groupTree.hostOf(g, s);
      const collapsedProjectGroups = new Set(['__section_groups__', 'sg:a']);
      const sgKey = (id) => 'sg:' + id;
      const persistCollapsedGroups = () => {};
      const persistSessionGroups = () => { sessionGroups = groupTree.settle(sessionGroups); saves++; };
      const sgSameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
      ${names.map(body).join('\n')}
      const paths = () => sgTreeRows().map((r) => sgPathOf(r.group));
      const picks = (q, opts) => sgPickerRows(q, opts).map((r) => r.create ? '+' + r.create : r.path);
      const collapsed = () => [...collapsedProjectGroups];
      const show = (parent = null) => sessionGroups.filter((g) => g.parent === parent).map((g) =>
        (g.bare ? '' : g.name + '[') + g.members.map((m) => pathBasename(m.ref) + (m.under ? '<' + pathBasename(m.under) : '')).join(' ') +
        (g.bare ? '' : ']') + (sessionGroups.some((c) => c.parent === g.id) ? '{' + show(g.id) + '}' : '')).join(', ');
      const project = (ref) => ({ kind: 'project', ref });
      const group = (ref) => ({ kind: 'group', ref });`,
      ctx,
    );
    return (code) => vm.runInContext(code, ctx);
  };
  const chain = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `c${i}`, parent: i ? `c${i - 1}` : null }));
  const base = [
    { id: 'a', name: 'Backend' },
    { id: 'b', name: 'Billing', parent: 'a' },
    { id: 'f', name: 'Frontend' },
  ];

  it('lists the groups as the sidebar draws them', () => {
    assert.deepEqual([...tree(base)('paths()')], ['Backend', 'Backend/Billing', 'Frontend']);
  });

  it('uncollapses every group around a session', () => {
    const run = tree([{ id: 'a', name: 'Backend' }, { id: 'b', name: 'Billing', parent: 'a', members: [{ type: 'session', ref: 's1' }] }]);
    run(`collapsedProjectGroups.add('sg:b')`);
    assert.equal(run('uncollapseFor(sessions[0])'), true);
    assert.deepEqual([...run('collapsed()')], []);
  });

  it('nests a group and uncollapses where it lands', () => {
    const run = tree(base);
    assert.equal(run(`sgMoveGroup('f', { parent: 'b' })`), '');
    assert.deepEqual([...run('paths()')], ['Backend', 'Backend/Billing', 'Backend/Billing/Frontend']);
    assert.deepEqual([...run('collapsed()')], []);
  });

  it('moves a group to the top level beside a sibling', () => {
    const run = tree(base);
    run(`sgMoveGroup('b', { parent: null, near: 'a' })`);
    assert.deepEqual([...run('paths()')], ['Billing', 'Backend', 'Frontend']);
    run(`sgMoveGroup('b', { parent: null, near: 'f', after: true })`);
    assert.deepEqual([...run('paths()')], ['Backend', 'Frontend', 'Billing']);
  });

  it('refuses a cycle and a tree deeper than the server allows', () => {
    const run = tree(base);
    assert.match(run(`sgMoveGroup('a', { parent: 'b' })`), /into itself/);
    assert.match(run(`sgMoveGroup('a', { parent: 'a' })`), /into itself/);
    assert.equal(run('saves'), 0);
    const deep = tree([...chain(8), { id: 'x', name: 'x' }, { id: 'y', name: 'y', parent: 'x' }]);
    assert.equal(deep(`sgCanNest('x', 'c7')`), false);
    assert.equal(deep(`sgCanNest('x', 'c6')`), false);
    assert.equal(deep(`sgCanNest('y', 'c6')`), true);
    assert.equal(deep(`sgCanNest(null, 'c7')`), false);
  });

  it('keeps sibling names unique on a move and on a new group', () => {
    const run = tree([...base, { id: 'b2', name: 'billing', parent: 'f' }]);
    assert.match(run(`sgMoveProblem('b2', 'a')`), /already has a group named/);
    assert.match(run(`sgMoveGroup('b2', { parent: 'a' })`), /already has/);
    assert.equal(run(`sgMoveProblem('b2', null)`), '');
    assert.match(run(`sgMoveProblem('a', 'b')`), /into itself/);
    assert.equal(run(`sgCreateGroup('Billing', 'a').name`), 'Billing 2');
    assert.equal(run(`sgCreateGroup('').name`), 'Group 3');
  });

  it('finds the groups a search names, with their parents', () => {
    const run = tree(base);
    assert.deepEqual([...run(`[...sgSearchGroupIds('billing')]`)].sort(), ['a', 'b']);
    assert.deepEqual([...run(`[...sgSearchGroupIds('zzz')]`)], []);
  });

  it('makes the missing steps of a typed path and reuses the rest', () => {
    const run = tree(base);
    assert.equal(run(`sgEnsurePath(' backend / billing ').id`), 'b');
    assert.equal(run('saves'), 0);
    run(`sgEnsurePath('Backend/Clients/Acme')`);
    assert.deepEqual([...run('paths()')], [
      'Backend',
      'Backend/Billing',
      'Backend/Clients',
      'Backend/Clients/Acme',
      'Frontend',
    ]);
    assert.equal(run(`sgEnsurePath('a//b')`), null);
  });

  const project = (ref) => ({ type: 'project', ref });
  const session = (ref, more) => ({ type: 'session', ref, ...more });
  const withProjects = [
    { id: 'a', name: 'A', members: [project('C:/api'), project('C:/web'), session('x', { under: 'C:/web' }), session('y')] },
    { id: 'k', name: 'Kid', parent: 'a' },
    { id: 'b', name: 'B' },
  ];

  it('places a project between groups, and back into one, with the sessions under it', () => {
    const run = tree(withProjects);
    assert.equal(run(`sgPlaceBlock(project('C:/web'), { near: group('b') })`), '');
    assert.equal(run('show()'), 'A[api y]{Kid[]}, web x<web, B[]');
    assert.equal(run(`sgLevelOf(project('C:/web'))`), null);
    run(`sgPlaceBlock(group('b'), { near: project('C:/web') })`);
    assert.equal(run('show()'), 'A[api y]{Kid[]}, B[], web x<web');
    run(`sgAssign('b', 'project', 'C:/web')`);
    assert.equal(run('show()'), 'A[api y]{Kid[]}, B[web x<web]');
  });

  it('puts a group between the projects of a group and keeps the rest in order', () => {
    const run = tree(withProjects);
    run(`sgPlaceBlock(group('b'), { parent: 'a', near: project('C:/web') })`);
    assert.equal(run('show()'), 'A[y]{api, B[], web x<web, Kid[]}');
  });

  it('orders the projects of one group without lifting them', () => {
    const run = tree(withProjects);
    run(`sgPlaceBlock(project('C:/api'), { parent: 'a', near: project('C:/web'), after: true })`);
    assert.equal(run('show()'), 'A[web api x<web y]{Kid[]}, B[]');
  });

  it('lets a placed project share a name with a group, and names it when it becomes one', () => {
    const run = tree([{ id: 'g', name: 'api' }, { id: 'p', name: 'api', bare: true, members: [project('C:/api')] }]);
    assert.equal(run(`sgMoveProblem('p', null)`), '');
    assert.deepEqual([...run('paths()')], ['api']);
    run(`sgGroupAround('project', 'C:/api', '')`);
    assert.deepEqual([...run('paths()')], ['api', 'api 2']);
  });

  it('offers the matches first, then a row that makes the typed path', () => {
    const run = tree([...base, { id: 'o', name: 'Ops', parent: 'f' }]);
    assert.deepEqual([...run(`picks('')`)], ['Backend', 'Backend/Billing', 'Frontend', 'Frontend/Ops']);
    assert.deepEqual([...run(`picks('front ops')`)], ['Frontend/Ops', '+front ops']);
    assert.deepEqual([...run(`picks('bil')`)], ['Backend/Billing', '+bil']);
    assert.deepEqual([...run(`picks('backend/billing')`)], ['Backend/Billing']);
    assert.deepEqual([...run(`picks('a//b')`)], []);
    assert.deepEqual([...run(`picks('', { exclude: new Set(['a', 'b']) })`)], ['Frontend', 'Frontend/Ops']);
  });
});
