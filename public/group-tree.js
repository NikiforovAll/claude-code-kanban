// Loaded by the page as a plain script and by lib/user-groups.js through require, so the board's
// transient sweep and the server's prune and expiry delete nested groups by one rule. The sidebar
// and the CLI's `session map` and `group list` place a session by the functions below.
const groupTree = (() => {
  const projectKeyOf = (session) =>
    (typeof projectMatch === 'undefined' ? require('./project-match') : projectMatch).sessionProjectKey(session);

  function memberGroup(groups, type, ref) {
    return groups.find((g) => g.members.some((m) => m.type === type && m.ref === ref)) || null;
  }

  function sessionGroup(groups, session) {
    const project = projectKeyOf(session);
    return memberGroup(groups, 'session', session.id) || (project ? memberGroup(groups, 'project', project) : null);
  }

  function childAnchors(groups, list) {
    const out = new Map();
    if (!list.some((s) => s.nest?.child)) return out;
    const byId = new Map(list.map((s) => [s.id, s]));
    const placed = new Set();
    for (const g of groups) for (const m of g.members) if (m.type === 'session') placed.add(m.ref);
    const up = (s) => (s.nest?.child && !placed.has(s.id) ? byId.get(s.nest.parent) : null);
    for (const s of list) {
      let anchor = up(s);
      if (!anchor) continue;
      for (let hop = 1; hop < 4; hop++) {
        const next = up(anchor);
        if (!next || next === s) break;
        anchor = next;
      }
      out.set(s.id, anchor);
    }
    return out;
  }

  function hostOf(group, session) {
    const m = group.members.find((x) => x.type === 'session' && x.ref === session.id);
    const isMemberProject = (path) => !!path && group.members.some((x) => x.type === 'project' && x.ref === path);
    if (m?.under && isMemberProject(m.under)) return m.under;
    const own = projectKeyOf(session);
    if (!m?.loose && isMemberProject(own)) return own;
    return null;
  }

  // The groups `goes` names whose child groups all go too.
  function cascade(groups, goes) {
    const children = new Map();
    for (const g of groups) {
      if (!children.has(g.parent)) children.set(g.parent, []);
      children.get(g.parent).push(g);
    }
    const memo = new Map();
    const all = (g) => {
      if (!memo.has(g)) memo.set(g, goes(g) && (children.get(g.id) || []).every(all));
      return memo.get(g);
    };
    return new Set(groups.filter(all));
  }
  return { cascade, memberGroup, sessionGroup, childAnchors, hostOf };
})();

if (typeof module === 'object' && module.exports) module.exports = groupTree;
