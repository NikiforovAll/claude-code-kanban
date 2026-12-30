// Expiry of per-session state cck writes. The rule and the sweep: docs/retention.md.

const fs = require('node:fs/promises');
const path = require('node:path');
const { readSettings } = require('./claude-settings');
const { normalizeProjectPath } = require('../public/project-match');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CLEANUP_DAYS = 30;
// A started session writes its transcript a moment after the record; the sweep must not
// read that gap as a deleted transcript.
const GRACE_MS = 60 * 60 * 1000;
const MAX_DISPATCHED = 500;
const MAX_CONTEXT_STATUS = 2000;

// Only the config dir's settings: retention is per config dir, not per project.
function retentionMs(claudeDir) {
  const days = readSettings(path.join(claudeDir, 'settings.json'))?.cleanupPeriodDays;
  return (Number.isInteger(days) && days > 0 ? days : DEFAULT_CLEANUP_DAYS) * DAY_MS;
}

// `known` is the set of session ids with a transcript, or null when the scan found none,
// so a failed scan never reads as every transcript gone.
function isExpired(id, at, { known, maxAgeMs, now }) {
  const age = now - at;
  if (age < GRACE_MS) return false;
  return (known && !known.has(id)) || age > maxAgeMs;
}

// Deletes the expired entries of a session-keyed map and returns how many went. `maxAgeMs` can be a
// function of the entry and its id. With `max`, only the newest `max` entries stay.
function pruneMap(map, atOf, { known, maxAgeMs, now, max = Infinity }) {
  let removed = 0;
  for (const [id, entry] of map) {
    const maxAge = typeof maxAgeMs === 'function' ? maxAgeMs(entry, id) : maxAgeMs;
    if (isExpired(id, atOf(entry), { known, maxAgeMs: maxAge, now })) {
      map.delete(id);
      removed++;
    }
  }
  if (map.size > max) {
    const over = [...map].sort(([, a], [, b]) => atOf(b) - atOf(a)).slice(max);
    for (const [id] of over) map.delete(id);
    removed += over.length;
  }
  return removed;
}

const textOrNull = (v) => (typeof v === 'string' && v ? v : null);

function dispatchedEntry(e) {
  return {
    parent: textOrNull(e.parent),
    child: e.child === true,
    at: e.at,
    name: textOrNull(e.name),
    group: textOrNull(e.group),
    cwd: textOrNull(e.cwd),
    worktree: e.worktree === true ? true : textOrNull(e.worktree),
    ...(textOrNull(e.taskList) && { taskList: e.taskList }),
  };
}

/**
 * Sessions started through `dispatch start`, kept after their terminal ends so the card
 * keeps its marker, and across a restart so `dispatch list` finds a session cck resumes.
 * @param {object} o
 * @param {() => object|null} o.load returns `{version: 1, sessions: {[id]: {parent, child, at, name, group, cwd, worktree, taskList?}}}` or null
 * @param {(data: object) => void} o.save
 */
function createDispatchedStore({ load, save, now = Date.now }) {
  // Insertion order is oldest first, so the cap drops the first key.
  const entries = new Map();
  const saved = load()?.sessions;
  if (saved && typeof saved === 'object') {
    for (const [id, e] of Object.entries(saved)) {
      if (!e || !Number.isFinite(e.at)) continue;
      entries.set(id, dispatchedEntry(e));
    }
  }

  const persist = () => save({ version: 1, sessions: Object.fromEntries(entries) });

  function record(id, info = {}) {
    entries.delete(id);
    entries.set(id, dispatchedEntry({ ...info, at: now() }));
    if (entries.size > MAX_DISPATCHED) entries.delete(entries.keys().next().value);
    persist();
  }

  // `dispatch resume` by `info.parent`: that session is the starter from now on, and the entry
  // counts as new again. A card nested under another starter leaves the nesting, so it does not
  // jump under the new one.
  function adopt(id, info = {}) {
    const e = entries.get(id);
    if (!e) return record(id, info);
    const moved = info.parent && e.parent !== info.parent;
    record(id, moved ? { ...e, parent: info.parent, child: false } : e);
  }

  function move(from, to) {
    const e = entries.get(from);
    if (!e || entries.has(to)) return false;
    entries.delete(from);
    entries.set(to, e);
    persist();
    return true;
  }

  // Returns whether the flag changed; writes only then.
  function setChild(id, child) {
    const e = entries.get(id);
    if (!e || e.child === child) return false;
    e.child = child;
    persist();
    return true;
  }

  // Returns how many entries went; writes only when one did.
  function prune({ known, maxAgeMs }) {
    const removed = pruneMap(entries, (e) => e.at, { known, maxAgeMs, now: now() });
    if (removed) persist();
    return removed;
  }

  // Derived, not kept: cck resumes every terminal on restart, and a list kept in memory
  // would lose those sessions.
  const row = (session, { at, ...m }) => ({ session, ...m, startedAt: at });

  function running(isRunning, { parent } = {}) {
    const out = [];
    for (const [session, m] of entries) {
      if (isRunning(session) && (!parent || m.parent === parent)) out.push(row(session, m));
    }
    return out;
  }

  // The markers with no running terminal, newest first: what `dispatch resume` can continue.
  // `total` counts every match, so the caller can say how many `limit` left out.
  // The folder is matched by string, with no file access, so the list stays cheap.
  function stopped(isRunning, q = {}) {
    const { since, limit } = q;
    const rows = [];
    const parent = textOrNull(q.parent);
    const wantName = textOrNull(q.name)?.toLowerCase();
    const wantGroup = textOrNull(q.group)?.toLowerCase();
    const root = textOrNull(q.cwd) && normalizeProjectPath(q.cwd);
    const under = (dir) => {
      const d = normalizeProjectPath(dir);
      return d === root || d.startsWith(`${root}/`);
    };
    for (const [session, m] of entries) {
      if (isRunning(session)) continue;
      if (parent && m.parent !== parent) continue;
      if (since && m.at < since) continue;
      if (root && !(m.cwd && under(m.cwd))) continue;
      if (wantGroup && m.group?.toLowerCase() !== wantGroup) continue;
      if (wantName && !m.name?.toLowerCase().includes(wantName)) continue;
      rows.push(row(session, m));
    }
    rows.sort((a, b) => b.startedAt - a.startedAt);
    return { stopped: rows.slice(0, limit), total: rows.length };
  }

  return { record, adopt, move, setChild, prune, running, stopped, get: (id) => entries.get(id) || null, entries: () => entries.entries() };
}

// Names only, no stat or parse: the sweep needs which transcripts exist, not what they hold.
// `ids` are session ids and `dirs` the project dir names holding at least one transcript. Null
// when none is found, so a missing or unreadable projects dir never reads as every transcript gone.
async function scanTranscripts(projectsDir) {
  const ids = new Set();
  const dirs = new Set();
  let entries;
  try {
    entries = await fs.readdir(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    try {
      for (const f of await fs.readdir(path.join(projectsDir, d.name))) {
        if (!f.endsWith('.jsonl')) continue;
        ids.add(f.slice(0, -'.jsonl'.length));
        dirs.add(d.name);
      }
    } catch {}
  }
  return ids.size ? { ids, dirs } : null;
}

async function expireFiles(dir, names, idOf, opts) {
  let removed = 0;
  const kept = [];
  for (const f of names) {
    const file = path.join(dir, f);
    try {
      const { mtimeMs } = await fs.stat(file);
      if (isExpired(idOf(f), mtimeMs, opts)) {
        await fs.rm(file, { force: true });
        removed++;
      } else kept.push({ file, mtimeMs });
    } catch {}
  }
  return { removed, kept };
}

// `<dir>/<session id>/<ts>.md`, one folder per session.
async function pruneSessionDirs(dir, { known, maxAgeMs, now = Date.now() }) {
  let removed = 0;
  let sessionDirs;
  try {
    sessionDirs = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const d of sessionDirs) {
    if (!d.isDirectory()) continue;
    const sessionDir = path.join(dir, d.name);
    try {
      const files = await fs.readdir(sessionDir);
      const res = await expireFiles(sessionDir, files, () => d.name, { known, maxAgeMs, now });
      removed += res.removed;
      // An old mtime means no file was added since the read, so a review written right
      // now cannot lose its folder.
      if (!res.kept.length && now - (await fs.stat(sessionDir)).mtimeMs >= GRACE_MS) await fs.rmdir(sessionDir);
    } catch {}
  }
  return removed;
}

// `<dir>/<session id>.json`, written by the plugin mod. The cap guards users who keep
// transcripts forever; it drops the oldest by mtime.
async function pruneContextStatus(dir, { known, maxAgeMs, now = Date.now(), max = MAX_CONTEXT_STATUS }) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return 0;
  }
  const jsonNames = names.filter((f) => f.endsWith('.json'));
  let { removed, kept } = await expireFiles(dir, jsonNames, (f) => f.slice(0, -'.json'.length), { known, maxAgeMs, now });
  if (kept.length > max) {
    kept.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const { file } of kept.slice(max)) {
      try {
        await fs.rm(file, { force: true });
        removed++;
      } catch {}
    }
  }
  return removed;
}

// `<dir>/<task list id>.json` maps session id → `{project, updatedAt}`, written by the plugin mod.
// A file with no sessions left is deleted.
async function pruneTaskMaps(dir, { known, maxAgeMs, now = Date.now() }) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const f of names.filter((n) => n.endsWith('.json'))) {
    const file = path.join(dir, f);
    try {
      const map = new Map(Object.entries(JSON.parse(await fs.readFile(file, 'utf8'))));
      const n = pruneMap(map, (e) => Date.parse(e?.updatedAt), { known, maxAgeMs, now });
      if (!n) continue;
      removed += n;
      if (map.size) await fs.writeFile(file, JSON.stringify(Object.fromEntries(map)));
      else await fs.rm(file, { force: true });
    } catch {}
  }
  return removed;
}

module.exports = {
  pruneMap,
  createDispatchedStore,
  scanTranscripts,
  pruneSessionDirs,
  pruneContextStatus,
  pruneTaskMaps,
  retentionMs,
  GRACE_MS,
  MAX_DISPATCHED,
  DAY_MS,
};
