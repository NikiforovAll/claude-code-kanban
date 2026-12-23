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

  // A bare group is a project placed among the groups: it holds that one project, has no child
  // group, and draws as the project alone. A board that does not know the flag shows it as a group.
  const bareProject = (group) => (group.bare ? group.members.find((m) => m.type === 'project')?.ref : null) ?? null;

  const canBeBare = (groups, group) =>
    group.members.filter((m) => m.type === 'project').length === 1 && !groups.some((g) => g.parent === group.id);

  // The groups a user can name and move things to.
  const named = (groups) => groups.filter((g) => !g.bare);

  const siblingNamed = (groups, name, parent, except = null) =>
    named(groups).find(
      (g) =>
        g.id !== except &&
        (g.parent ?? null) === (parent ?? null) &&
        g.name.trim().toLowerCase() === name.trim().toLowerCase(),
    );

  function freeName(groups, base, parent, except) {
    let name = base;
    for (let n = 2; siblingNamed(groups, name, parent, except); n++) name = `${base} ${n}`;
    return name;
  }

  // Turns a bare group into a named one in its place.
  function unwrap(groups, group) {
    delete group.bare;
    group.name = freeName(groups, group.name, group.parent, group.id);
  }

  // Drops a bare group that lost its project, and unwraps one that holds more.
  function settle(groups) {
    return groups.filter((g) => {
      if (!g.bare || canBeBare(groups, g)) return true;
      if (!bareProject(g) && !groups.some((c) => c.parent === g.id)) return false;
      unwrap(groups, g);
      return true;
    });
  }

  // The bare groups in front of the first real child group draw with the group's own projects,
  // above its loose sessions; the rest draw below them.
  function splitChildren(children) {
    const at = children.findIndex((c) => !c.bare);
    return at < 0 ? [children, []] : [children.slice(0, at), children.slice(at)];
  }

  function hostOf(group, session) {
    if (group.bare) return bareProject(group);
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
  return {
    cascade,
    memberGroup,
    sessionGroup,
    childAnchors,
    hostOf,
    bareProject,
    canBeBare,
    named,
    siblingNamed,
    freeName,
    unwrap,
    settle,
    splitChildren,
  };
})();

if (typeof module === 'object' && module.exports) module.exports = groupTree;
