// Per-session pane layout: the tabs next to Board, and the session's tab row (public/tab-order.js). The file is the
// only copy, shared by every board process on the config dir, the CLI and the agent. Which tab is on screen is each
// browser tab's own state, not stored here. Expiry: docs/retention.md.

const path = require('node:path');
const { httpError } = require('./http-error');
const { canonicalPath } = require('./linked-docs');
const { isLoopbackAddress } = require('./net-guard');
const { oneLine } = require('./one-line');
const { pruneMap } = require('./retention');
const { cleanRow, isPaneId, changeRow: changedRow, openRow, defaultTabs } = require('../public/tab-order');

const MAX_PANES = 50;
const MAX_TITLE = 100;
const FILE_KINDS = new Set(['html', 'markdown', 'text', 'image']);
// A shell pane's target is the id of its PTY, and its `cwd` the folder the shell starts in. With a `block` it runs that
// block of the terminal backend instead (lib/terminal-backends.js). `parent` is the target of the pane whose block opened it, and
// `apart` marks one in a tab of its own, which stays when that pane closes.
const KINDS = new Set([...FILE_KINDS, 'url', 'message', 'scratchpad', 'shell']);
const MAX_MESSAGE_TARGET = 300;
const isFileKind = (kind) => FILE_KINDS.has(kind);

const portOf = (u) => Number(u.port || (u.protocol === 'https:' ? 443 : 80));

// A frame with allow-scripts plus allow-same-origin on the board's origin or the hub's can reach
// into its parent and drop its own sandbox. Every name either one is served under counts.
function isOwnOrigin(url, { boardPort, boardHosts = [], hubUrl }) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const port = portOf(u);
  const loopback = isLoopbackAddress(u.hostname);
  if (u.protocol === 'http:' && port === boardPort && (loopback || boardHosts.includes(u.hostname))) return true;
  let hub;
  try {
    hub = new URL(hubUrl);
  } catch {
    return false;
  }
  const hubHost = u.hostname === hub.hostname || (loopback && isLoopbackAddress(hub.hostname));
  return u.protocol === hub.protocol && port === portOf(hub) && hubHost;
}

const nameMatchers = [
  (names, word) => names.includes(word),
  (names, word) => names.some((n) => n.replace(/\.[^.]+$/, '') === word),
  (names, word) => names.some((n) => n.includes(word)),
];

// The panes a title, a file name or a target means, from the strictest rule that matches any.
function findPanes(panes, word, target) {
  const key = canonicalPath(target);
  const same = panes.filter((p) => canonicalPath(p.target) === key);
  if (same.length) return same;
  const wanted = word.toLowerCase();
  const namesOf = (p) => [p.title, ...(isFileKind(p.kind) ? [path.basename(p.target)] : [])].map((n) => n.toLowerCase());
  for (const matches of nameMatchers) {
    const found = panes.filter((p) => matches(namesOf(p), wanted));
    if (found.length) return found;
  }
  return [];
}

const emptyLayout = () => ({ rev: 0, nextId: 1, panes: [], row: cleanRow(), updatedAt: null });

const targetKey = (kind, target) =>
  isFileKind(kind)
    ? `file:${canonicalPath(target)}`
    : kind === 'scratchpad'
      ? `scratchpad:${canonicalPath(target)}`
      : `${kind}:${target}`;

function defaultTitle(kind, target) {
  if (kind === 'message') return 'Message';
  if (kind === 'shell') return 'Shell';
  if (kind === 'scratchpad') return path.basename(path.dirname(target));
  if (kind !== 'url') return path.basename(target);
  try {
    return new URL(target).host;
  } catch {
    return target;
  }
}

const paneTitle = (kind, target, title) => oneLine(title, MAX_TITLE) || oneLine(defaultTitle(kind, target), MAX_TITLE);

const idNumber = (id) => Number(id.slice(1)) || 0;

function cleanLayout(raw) {
  if (!raw || !Array.isArray(raw.panes) || !Number.isFinite(raw.updatedAt)) return null;
  const ids = new Set();
  const panes = raw.panes.filter((p) => {
    const ok = p && typeof p.id === 'string' && !ids.has(p.id) && KINDS.has(p.kind) && typeof p.target === 'string' && p.target;
    if (ok) ids.add(p.id);
    return ok;
  });
  const nextId = Math.max(Number.isInteger(raw.nextId) ? raw.nextId : 1, ...panes.map((p) => idNumber(p.id) + 1));
  const rev = Number.isInteger(raw.rev) && raw.rev > 0 ? raw.rev : 1;
  return { rev, nextId, panes: panes.slice(0, MAX_PANES), row: cleanRow(raw.row), updatedAt: raw.updatedAt };
}

// Drops closed panes. An add-on that has no tab keeps its place, because its list is not here and it can come back.
function withoutClosedPanes({ order, groups, splits, closed }, panes) {
  const open = (id) => !isPaneId(id) || panes.some((p) => p.id === id);
  return {
    order: order.filter(open),
    groups: groups.map((g) => ({ ...g, ids: g.ids.filter(open) })).filter((g) => g.ids.length),
    splits: splits.filter((p) => open(p.l) && open(p.r)),
    closed,
  };
}

// The panes come in the order of the row.
function publicLayout(l) {
  const byId = new Map(l.panes.map((p) => [p.id, p]));
  const { order } = openRow(l.row, { ids: [...byId.keys()] });
  return { rev: l.rev, panes: order.map((id) => ({ ...byId.get(id) })), row: structuredClone(l.row), updatedAt: l.updatedAt };
}

/**
 * Every write re-reads the file first, so two boards on one config dir add to each other's
 * layouts instead of overwriting them. The read-to-rename window is left open: both writers
 * are one user's own board tabs and CLI calls.
 *
 * @param {object} o
 * @param {() => object|null|undefined} o.load returns `{version: 2, sessions: {[id]: {rev, nextId, panes, row, updatedAt}}}`,
 *   null when there is no file, or undefined when the file has not changed since the last load or save
 * @param {(data: object) => void} o.save
 * @param {(sessionId: string, layout: object) => void} [o.onChange] called for each layout whose rev
 *   moved, from this store's writes and from `reload()` alike
 */
function createPaneStore({ load, save, onChange = () => {}, now = Date.now }) {
  let bySession = new Map();

  function reload() {
    const data = load();
    if (data === undefined) return;
    const next = new Map();
    const saved = data?.sessions;
    if (saved && typeof saved === 'object') {
      for (const [id, raw] of Object.entries(saved)) {
        const layout = cleanLayout(raw);
        if (layout) next.set(id, layout);
      }
    }
    const before = bySession;
    bySession = next;
    for (const [id, layout] of next) {
      if (before.get(id)?.rev !== layout.rev) onChange(id, publicLayout(layout));
    }
  }
  reload();

  const persist = () => save({ version: 2, sessions: Object.fromEntries(bySession) });

  function write(sessionId, layout) {
    layout.rev += 1;
    layout.updatedAt = now();
    layout.row = withoutClosedPanes(layout.row, layout.panes);
    bySession.set(sessionId, layout);
    persist();
    onChange(sessionId, publicLayout(layout));
    return publicLayout(layout);
  }

  function get(sessionId) {
    const layout = bySession.get(sessionId);
    return publicLayout(layout || emptyLayout());
  }

  // The same target added again returns its pane where it is, so a repeated `pane add` is harmless.
  // `show` marks a show card's file, which the board renders with the card's theme.
  function add(sessionId, { kind, target, title, show, cwd, run, block, parent, apart, autoTitle }) {
    if (!KINDS.has(kind)) throw httpError(400, `Unknown pane kind: ${kind}`, 'bad_kind');
    if (kind === 'message' && target.length > MAX_MESSAGE_TARGET) {
      throw httpError(400, `A message target holds at most ${MAX_MESSAGE_TARGET} characters`, 'bad_target');
    }
    reload();
    const layout = bySession.get(sessionId) || emptyLayout();
    const key = targetKey(kind, target);
    const existing = layout.panes.find((p) => targetKey(p.kind, p.target) === key);
    if (existing) return { pane: { ...existing }, added: false, layout: publicLayout(layout) };
    if (layout.panes.length >= MAX_PANES) throw httpError(409, `A session holds at most ${MAX_PANES} panes`, 'pane_limit');
    const pane = {
      id: `p${layout.nextId++}`,
      kind,
      target,
      title: paneTitle(kind, target, title),
      ...(show && { show: true }),
      ...(cwd && { cwd }),
      ...(run && { run }),
      ...(block && { block }),
      ...(parent && { parent }),
      ...(apart && { apart }),
      ...(autoTitle && { autoTitle }),
      addedAt: now(),
    };
    layout.panes.push(pane);
    return { pane: { ...pane }, added: true, layout: write(sessionId, layout) };
  }

  // Returns the new layout, or null when the session has no such pane. An emptied layout stays
  // until retention drops it, so its ids and rev keep counting up. The panes that its block opened beside it go with it.
  function remove(sessionId, paneId) {
    reload();
    const layout = bySession.get(sessionId);
    const i = layout ? layout.panes.findIndex((p) => p.id === paneId) : -1;
    if (i < 0) return null;
    const [{ block, target }] = layout.panes.splice(i, 1);
    if (block) layout.panes = layout.panes.filter((p) => p.parent !== target || p.apart);
    return write(sessionId, layout);
  }

  // Drops the show panes of these files; returns the new layout, or null when none matched.
  function removeShow(sessionId, files) {
    reload();
    const layout = bySession.get(sessionId);
    if (!layout) return null;
    const keys = new Set(files.map((f) => targetKey('html', f)));
    const kept = layout.panes.filter((p) => !(p.show && keys.has(targetKey(p.kind, p.target))));
    if (kept.length === layout.panes.length) return null;
    layout.panes = kept;
    return write(sessionId, layout);
  }

  // An empty title gives the pane its default title back. Returns null when the session has no such pane.
  // `auto` is for the title that a block gives its own pane, until the user renames it.
  function rename(sessionId, paneId, title, { auto } = {}) {
    reload();
    const layout = bySession.get(sessionId);
    const pane = layout?.panes.find((p) => p.id === paneId);
    if (!pane) return null;
    const next = paneTitle(pane.kind, pane.target, title);
    if (next === pane.title || (auto && !pane.autoTitle)) return get(sessionId);
    pane.title = next;
    if (!auto) delete pane.autoTitle;
    return write(sessionId, layout);
  }

  // Returns null when the session has no such pane.
  function setDock(sessionId, paneId, on) {
    reload();
    const layout = bySession.get(sessionId);
    const pane = layout?.panes.find((p) => p.id === paneId);
    if (!pane) return null;
    if (on && pane.kind !== 'url') throw httpError(400, 'Only a URL pane can go in the dock', 'bad_dock');
    if (!!pane.dock === on) return get(sessionId);
    if (on) pane.dock = true;
    else delete pane.dock;
    return write(sessionId, layout);
  }

  const rowTabs = (layout, { addonIds, firstTab, ...others }) => ({ ids: defaultTabs([...addonIds, ...layout.panes.map((p) => p.id)], firstTab), ...others });

  // The tab row as the board shows it. `others` is `{addonIds, firstTab, hidden, idle}`: the session's add-ons,
  // the First tab setting, and the rest of `tabs` in public/tab-order.js.
  function row(sessionId, others) {
    const layout = bySession.get(sessionId) || emptyLayout();
    return openRow(layout.row, rowTabs(layout, others));
  }

  // One change of public/tab-order.js. Returns null when it cannot be made; writes only when the row differs.
  function changeRow(sessionId, others, change) {
    reload();
    const layout = bySession.get(sessionId) || emptyLayout();
    const next = changedRow(layout.row, rowTabs(layout, others), change);
    if (!next) return null;
    if (JSON.stringify(next) === JSON.stringify(layout.row)) return publicLayout(layout);
    layout.row = next;
    return write(sessionId, layout);
  }

  // Returns how many layouts went; writes only when one did.
  function prune({ known, maxAgeMs }) {
    reload();
    const removed = pruneMap(bySession, (l) => l.updatedAt, { known, maxAgeMs, now: now() });
    if (removed) persist();
    return removed;
  }

  function fileTargets() {
    const out = new Set();
    for (const layout of bySession.values()) {
      for (const p of layout.panes) if (isFileKind(p.kind)) out.add(p.target);
    }
    return out;
  }

  function blockTargets() {
    reload();
    return [...bySession.values()].flatMap((l) => l.panes.filter((p) => p.block).map((p) => p.target));
  }

  // The shell pane whose PTY has this id, with its session, or null.
  function shellPane(ptyId) {
    reload();
    for (const [sessionId, layout] of bySession) {
      const pane = layout.panes.find((p) => p.kind === 'shell' && p.target === ptyId);
      if (pane) return { ...pane, sessionId };
    }
    return null;
  }

  // The pane of a block and those that it opened. Any of them can be gone.
  function blockFamily(ptyId) {
    reload();
    for (const [sessionId, layout] of bySession) {
      const panes = layout.panes.filter((p) => p.block && (p.target === ptyId || p.parent === ptyId));
      if (panes.length) return { sessionId, panes };
    }
    return null;
  }

  return { get, add, remove, removeShow, rename, setDock, row, changeRow, prune, reload, fileTargets, blockTargets, blockFamily, shellPane };
}

module.exports = { createPaneStore, findPanes, isOwnOrigin, portOf, MAX_PANES, MAX_TITLE };
