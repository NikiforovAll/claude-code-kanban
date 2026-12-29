// The sidebar's tree for the CLI (`session map`): each session under its group and project block,
// placed by the rule the page uses (public/group-tree.js). It works on the rows of /api/sessions
// and knows nothing the browser keeps: dismissed sessions, saved order, collapsed groups.

const path = require('node:path');
const groupTree = require('../public/group-tree');
const { sessionProjectKey } = require('../public/project-match');

const sessionTitle = (s) => s.customTitle || s.name || s.slug || '';

// The board's badge rule (docs/session-states.md). `active` is a wider rule, for which rows show.
function sessionStatus(s) {
  if (!(s.hasRecentLog || s.hasActiveAgents || s.hasWaitingForUser)) return 'idle';
  return s.hasWaitingForUser ? 'wait' : 'active';
}

// What an agent can do with the session (docs/session-states.md, Reach).
function reachOf(s) {
  if (s.peerName) return 'live';
  return s.running ? 'unnamed' : 'stopped';
}

const baseName = (p) => path.win32.basename(String(p || '').replace(/[\\/]+$/, ''));

function rowOf(s, child = false) {
  const cwd = s.cwd || s.project || null;
  return {
    id: s.id,
    name: sessionTitle(s),
    peerName: s.peerName || null,
    status: sessionStatus(s),
    reach: reachOf(s),
    cwd,
    // The folder, not git's worktree name: a worktree whose folder was renamed keeps its first name.
    slot: baseName(cwd) || null,
    branch: s.gitBranch || null,
    worktree: s.worktree?.name || null,
    tasks: { open: (s.pending || 0) + (s.inProgress || 0), total: s.taskCount || 0 },
    pin: s.pin || null,
    dispatched: !!s.dispatched,
    ...(child ? { child: true } : {}),
  };
}

function groupBy(list, keyOf) {
  const out = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (out.has(key)) out.get(key).push(item);
    else out.set(key, [item]);
  }
  return out;
}

/**
 * @param {object[]} groups the store's flat list
 * @param {object[]} sessions rows of /api/sessions
 * @param {object} [o]
 * @param {Map<string, {name?: string}>} [o.starting] dispatches that run with no transcript yet
 * @param {boolean} [o.all] also empty groups, empty project blocks and members with no transcript
 */
function buildSessionMap(groups, sessions, { starting = new Map(), all = false } = {}) {
  const anchors = groupTree.childAnchors(groups, sessions);
  const placed = (s) => anchors.get(s.id) ?? s;
  const known = new Set(sessions.map((s) => s.id));
  const buckets = groupBy(sessions, (s) => groupTree.sessionGroup(groups, placed(s))?.id ?? null);
  const rows = (list) => {
    const kids = groupBy(list.filter((s) => anchors.has(s.id)), (s) => anchors.get(s.id));
    const out = [];
    for (const top of list) {
      if (anchors.has(top.id)) continue;
      out.push(rowOf(top));
      for (const s of kids.get(top) || []) out.push(rowOf(s, true));
      kids.delete(top);
    }
    for (const left of kids.values()) for (const s of left) out.push(rowOf(s, true));
    return out;
  };

  const ids = new Set(groups.map((g) => g.id));
  const children = groupBy(groups, (g) => (ids.has(g.parent) ? g.parent : null));

  const node = (g, prefix) => {
    const bucket = buckets.get(g.id) || [];
    const byProject = groupBy(bucket, (s) => groupTree.hostOf(g, placed(s)) || null);
    const loose = byProject.get(null) || [];
    const members = [];
    for (const m of g.members) {
      if (m.type !== 'project') continue;
      const list = byProject.get(m.ref) || [];
      if (list.length || all) members.push({ type: 'project', ref: m.ref, sessions: rows(list) });
    }
    const slot = new Map(g.members.map((m, i) => [`${m.type}:${m.ref}`, i]));
    const slotIndex = (s) => slot.get(`session:${placed(s).id}`) ?? slot.get(`project:${sessionProjectKey(placed(s))}`) ?? 0;
    members.push(...rows(loose.sort((a, b) => slotIndex(a) - slotIndex(b))).map((r) => ({ type: 'session', ...r })));
    let pending = 0;
    for (const m of g.members) {
      if (m.type !== 'session' || known.has(m.ref)) continue;
      const start = starting.get(m.ref);
      if (start) pending++;
      if (start || all) members.push({ type: 'session', id: m.ref, name: start?.name || '', reach: start ? 'starting' : 'gone' });
    }
    const groupPath = prefix ? `${prefix}/${g.name}` : g.name;
    const groupsUnder = (children.get(g.id) || []).map((c) => node(c, groupPath)).filter(Boolean);
    const active = bucket.filter((s) => sessionStatus(s) !== 'idle').length + groupsUnder.reduce((n, c) => n + c.active, 0);
    const total = bucket.length + pending + groupsUnder.reduce((n, c) => n + c.total, 0);
    if (!total && !all) return null;
    return {
      id: g.id,
      name: g.name,
      path: groupPath,
      ...(g.transient ? { transient: true } : {}),
      ...(g.bare ? { bare: true } : {}),
      active,
      total,
      members,
      groups: groupsUnder,
    };
  };

  return {
    groups: (children.get(null) || []).map((g) => node(g, '')).filter(Boolean),
    ungrouped: rows(buckets.get(null) || []),
  };
}

function eachGroup(nodes, fn) {
  for (const g of nodes) {
    fn(g);
    eachGroup(g.groups, fn);
  }
}

function findGroupNode(map, key) {
  const want = String(key).toLowerCase();
  const flat = [];
  eachGroup(map.groups, (g) => flat.push(g));
  const found = [(g) => g.id === key, (g) => g.path.toLowerCase() === want, (g) => g.name.toLowerCase() === want]
    .map((is) => flat.filter(is))
    .find((list) => list.length) || [];
  if (found.length === 1) return { group: found[0] };
  if (!found.length) return { error: `No group matches "${key}" with a session the map shows.` };
  return { error: `"${key}" matches ${found.length} groups: ${found.map((g) => g.path).join(', ')}. Pass the path or the id.` };
}

function flatRows(map) {
  const out = [];
  eachGroup(map.groups, (g) => {
    for (const m of g.members) {
      if (m.type === 'project') for (const r of m.sessions) out.push({ ...r, group: g.path, project: m.ref });
      else out.push({ ...m, group: g.path });
    }
  });
  for (const r of map.ungrouped) out.push({ ...r, group: null });
  return out;
}

function findRows(map, text) {
  const q = String(text).toLowerCase();
  const has = (v) => !!v && String(v).toLowerCase().includes(q);
  const rows = flatRows(map).filter((r) => r.id.toLowerCase().startsWith(q) || has(r.name) || has(r.peerName) || has(r.branch) || has(r.slot) || has(r.worktree));
  const exact = rows.filter((r) => isExactRow(r, q));
  return exact.length ? exact : rows;
}

function isExactRow(r, text) {
  const q = String(text).toLowerCase();
  return [r.id, r.name, r.peerName].some((v) => v?.toLowerCase() === q);
}

// A project member's count in `group list`: the sessions the map puts in that project block.
function projectCounts(groups, sessions) {
  const counts = new Map();
  eachGroup(buildSessionMap(groups, sessions, { all: true }).groups, (g) => {
    for (const m of g.members) if (m.type === 'project') counts.set(`${g.id}\0${m.ref}`, m.sessions.length);
  });
  return (group, project) => counts.get(`${group.id}\0${project}`) || 0;
}

module.exports = { buildSessionMap, findGroupNode, findRows, flatRows, groupBy, isExactRow, projectCounts, sessionStatus, sessionTitle };
