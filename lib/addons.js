// Add-ons: web pages on the rail beside the embedded terminal, or in a tab of the session's tab row
// (`place`; an entry without one is on the rail). A global entry shows in every session; a session's entries and its param overrides expire with the session (docs/retention.md).
// The file is shared by every board process on the config dir and the CLI, as panes.json is.

const path = require('node:path');
const { compileContract, createContractCache } = require('./addon-contract');
const { httpError } = require('./http-error');
const { isLoopbackAddress } = require('./net-guard');
const { oneLine } = require('./one-line');
const { pruneMap } = require('./retention');

const MAX_ADDONS = 20;
const MAX_TITLE = 100;
const MAX_ICON = 2;
const MAX_PARAM = 500;
const MAX_RUN = 1000;
const MAX_AGENT = 600;
const BUILTINS = ['sessionId', 'cwd', 'project'];
const PARAM_NAME = /^[A-Za-z][\w-]{0,31}$/;
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
// The rail order holds add-on and docked pane ids, which the store does not check: the board puts
// the rest of the rail after the listed ids, so an id that is gone costs nothing.
const MAX_ORDER = 100;
const MAX_RAIL_ID = 16;
const PLACES = ['rail', 'pane'];
const MAX_SESSIONS = 500;

function checkPlace(place) {
  if (!PLACES.includes(place)) throw httpError(400, `place must be ${PLACES.join(' or ')}`, 'bad_place');
  return place;
}

const cleanOrder = (raw) =>
  [...new Set((Array.isArray(raw) ? raw : []).filter((id) => typeof id === 'string' && id && id.length <= MAX_RAIL_ID))].slice(0, MAX_ORDER);

const placeholders = (url) => [...url.matchAll(PLACEHOLDER)].map((m) => m[1]);
// The placeholders of `url` that the board does not fill itself.
const neededParams = (url) => [...new Set(placeholders(url))].filter((name) => !BUILTINS.includes(name));
// The `agent` text with the placeholders that have a value filled; any other brace stays as written.
const fillAgent = (text, values) => text.replace(PLACEHOLDER, (m, k) => values[k] ?? m);
const sampleUrl = (url) => url.replace(PLACEHOLDER, 'x');
// The placeholders as they are, and `<value>` for each text between them.
const maskLiterals = (text) => {
  const literals = text.split(PLACEHOLDER).filter((_, i) => i % 2 === 0).map((t) => t && '<value>');
  const names = placeholders(text);
  return literals.map((t, i) => t + (i < names.length ? `{${names[i]}}` : '')).join('');
};

// The entry that an add with this URL and key updates.
const matchEntry = (entries, { url, key }) => (key && entries.find((e) => e.key === key)) || entries.find((e) => e.url === url && !(key && e.key));

// A value of '' in an override drops that key, so the entry's own value applies again.
function cleanParams(raw, { allowEmpty = false } = {}) {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw httpError(400, 'params must be an object', 'bad_param');
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!PARAM_NAME.test(k) || BUILTINS.includes(k)) throw httpError(400, `Bad param name: ${k}`, 'bad_param');
    if (typeof v !== 'string' || v.length > MAX_PARAM || (!v && !allowEmpty)) {
      throw httpError(400, `Param ${k} needs a value of at most ${MAX_PARAM} characters`, 'bad_param');
    }
    out[k] = v;
  }
  return out;
}

// Returns the URL with each placeholder filled by `x`, for the syntax and origin checks.
function checkAddonUrl(url, params) {
  if (typeof url !== 'string' || !url) throw httpError(400, 'url is required', 'bad_url');
  for (const name of neededParams(url)) {
    if (!(name in params)) {
      throw httpError(400, `No value for {${name}}: pass --param ${name}=<value>, or use {${BUILTINS.join('}, {')}}`, 'missing_param');
    }
  }
  const sample = sampleUrl(url);
  let u;
  try {
    u = new URL(sample);
  } catch {
    throw httpError(400, `Not a URL: ${url}`, 'bad_url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw httpError(400, 'An add-on URL must be http(s)', 'bad_url');
  return sample;
}

// cck starts `run` only for a page on this machine, so the port it checks is the server's own.
// An entry with a key keeps its folder without a run too: `addon list --all` finds the manifest there.
function cleanRun(run, cwd, sample, key) {
  if (cwd != null && (typeof cwd !== 'string' || !path.isAbsolute(cwd))) throw httpError(400, 'cwd must be an absolute path', 'bad_run');
  if (run == null || run === '') {
    if (cwd && !key) throw httpError(400, 'cwd needs run', 'bad_run');
    return cwd ? { cwd } : {};
  }
  if (typeof run !== 'string' || run.length > MAX_RUN || /[\r\n\0]/.test(run)) {
    throw httpError(400, `run must be one line of at most ${MAX_RUN} characters`, 'bad_run');
  }
  if (!isLoopbackAddress(new URL(sample).hostname)) throw httpError(400, 'A run command needs a URL on localhost', 'bad_run');
  return { run, ...(cwd && { cwd }) };
}

// How an agent uses the add-on. Refused when too long: an instruction cut short can mislead.
function cleanAgent(agent) {
  if (agent == null) return '';
  if (typeof agent !== 'string' || agent.length > MAX_AGENT) throw httpError(400, `agent must be a text of at most ${MAX_AGENT} characters`, 'bad_agent');
  return oneLine(agent, MAX_AGENT);
}

const emptyData = () => ({ nextId: 1, global: [], sessions: new Map() });

const isEntry = (e) => e && typeof e.id === 'string' && typeof e.url === 'string' && typeof e.title === 'string';

function cleanData(raw) {
  const data = emptyData();
  if (!raw || typeof raw !== 'object') return data;
  const ids = new Set();
  const keep = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((e) => isEntry(e) && !ids.has(e.id) && ids.add(e.id))
      .slice(0, MAX_ADDONS)
      .map((e) => {
        const entry = { ...e, params: e.params && typeof e.params === 'object' ? e.params : {} };
        if (!PLACES.includes(entry.place)) entry.place = 'rail';
        return entry;
      });
  data.global = keep(raw.global);
  for (const [sid, s] of Object.entries(raw.sessions || {})) {
    if (!s || !Number.isFinite(s.updatedAt)) continue;
    data.sessions.set(sid, {
      addons: keep(s.addons),
      params: s.params && typeof s.params === 'object' ? s.params : {},
      updatedAt: s.updatedAt,
      order: cleanOrder(s.order),
    });
  }
  const maxId = Math.max(0, ...[...ids].map((id) => Number(id.slice(1)) || 0));
  data.nextId = Math.max(Number.isInteger(raw.nextId) ? raw.nextId : 1, maxId + 1);
  return data;
}

const toFile = (data) => ({ version: 1, nextId: data.nextId, global: data.global, sessions: Object.fromEntries(data.sessions) });

/**
 * @param {object} o
 * @param {() => object|null|undefined} o.load the file's JSON, null when there is none, or undefined
 *   when it has not changed since the last load or save
 * @param {(data: object) => void} o.save
 * @param {(all: object[]) => void} [o.onChange] called with every entry, global then each session's, after
 *   a write and after a reload that changed something; the entries are the store's own, to read only
 * @param {(url: string) => boolean} [o.isOwnOrigin] true for a URL on the board's or the hub's origin
 */
function createAddonStore({ load, save, onChange = () => {}, isOwnOrigin = () => false, now = Date.now, log = console.warn }) {
  let data = emptyData();
  let saved = '';

  const contractOf = createContractCache(log);

  const stored = () => [...data.global, ...[...data.sessions.values()].flatMap((s) => s.addons)];
  const changed = () => onChange(stored());

  // No list carries the contract; `relay` says that there is one.
  const copy = ({ contract, ...e }) => ({ ...e, params: { ...e.params }, ...(contract !== undefined && { relay: true }) });

  function reload() {
    const raw = load();
    if (raw === undefined) return;
    data = cleanData(raw);
    const next = JSON.stringify(toFile(data));
    if (next === saved) return;
    saved = next;
    changed();
  }
  reload();

  function write() {
    const file = toFile(data);
    saved = JSON.stringify(file);
    save(file);
    changed();
  }

  const session = (sid) => data.sessions.get(sid) || { addons: [], params: {}, updatedAt: 0, order: [] };

  function touch(sid, s) {
    s.updatedAt = now();
    data.sessions.set(sid, s);
  }

  function list(sid) {
    const s = sid ? session(sid) : null;
    return {
      global: data.global.map(copy),
      session: s ? s.addons.map(copy) : [],
      params: s ? structuredClone(s.params) : {},
      order: s ? [...s.order] : [],
    };
  }

  // The session's rail order. An empty list goes back to the default order.
  function setOrder(sid, order) {
    if (!Array.isArray(order)) throw httpError(400, 'order must be a list of ids', 'bad_order');
    const next = cleanOrder(order);
    reload();
    const s = session(sid);
    if (JSON.stringify(next) === JSON.stringify(s.order)) return list(sid);
    touch(sid, Object.assign(s, { order: next }));
    write();
    return list(sid);
  }

  // The same URL added again in the same scope updates its entry with the title, icon, params and
  // run it is given, and keeps the rest, so a repeated bare add is harmless. `scope` is 'global' or a session id.
  // A `key` (an installer's name for the entry, such as a manifest id) finds the entry instead,
  // else the entry with the same URL, and the add replaces its fields: an update keeps the id and,
  // unless it names one, the place. `defaultPlace` counts only for a new entry, so it never undoes a move.
  // `fromSessions` (global only) takes the add-on's session entries off in the same write, so no session shows it twice.
  function add(scope, { url, title, icon, params, run, cwd, key, place, defaultPlace = 'rail', agent, contract, fromSessions = false }) {
    if (key != null && (typeof key !== 'string' || !KEY.test(key))) throw httpError(400, `Bad key: ${key}`, 'bad_key');
    if (place != null) checkPlace(place);
    checkPlace(defaultPlace);
    const clean = cleanParams(params);
    const sample = checkAddonUrl(url, clean);
    if (isOwnOrigin(sample)) throw httpError(400, 'An add-on cannot show the board or the hub itself', 'own_origin');
    const isGlobal = scope === 'global';
    if (fromSessions && !isGlobal) throw httpError(400, 'Only a global add moves the session entries', 'bad_scope');
    const start = cleanRun(run, cwd, sample, key);
    const usage = cleanAgent(agent);
    if (contract !== undefined) compileContract(contract);
    reload();
    const s = isGlobal ? null : session(scope);
    const addons = isGlobal ? data.global : s.addons;
    const glyph = [...oneLine(icon, 16)].slice(0, MAX_ICON).join('');
    const fields = { url, title: oneLine(title, MAX_TITLE) || new URL(sample).host, ...(glyph && { icon: glyph }), ...start, ...(usage && { agent: usage }), ...(contract !== undefined && { contract }), params: clean };
    const found = matchEntry(addons, { url, key });
    if (found) {
      let next = found;
      if (key) next = { id: found.id, key, ...fields, place: found.place, addedAt: found.addedAt };
      else {
        next = { ...found };
        if (oneLine(title, MAX_TITLE)) next.title = fields.title;
        if (glyph) next.icon = glyph;
        if (usage) next.agent = usage;
        if (contract !== undefined) next.contract = contract;
        if (Object.keys(clean).length) next.params = clean;
        if (start.run) {
          next.run = start.run;
          if (start.cwd) next.cwd = start.cwd;
          else delete next.cwd;
        }
      }
      if (place) next.place = place;
      const updated = JSON.stringify(next) !== JSON.stringify(found);
      const moved = fromSessions && takeFromSessions(next);
      if (updated || moved) {
        addons[addons.indexOf(found)] = next;
        if (!isGlobal) touch(scope, s);
        write();
      }
      return { addon: copy(next), added: false, updated };
    }
    if (addons.length >= MAX_ADDONS) throw httpError(409, `At most ${MAX_ADDONS} add-ons ${isGlobal ? 'are global' : 'per session'}`, 'addon_limit');
    const addon = { id: `a${data.nextId++}`, ...(key && { key }), ...fields, place: place ?? defaultPlace, addedAt: now() };
    addons.push(addon);
    if (fromSessions) takeFromSessions(addon);
    if (!isGlobal) touch(scope, s);
    write();
    return { addon: copy(addon), added: true };
  }

  // Each session keeps its values and the add-on's place in its order. Returns whether there was one.
  function takeFromSessions(shared) {
    let moved = false;
    for (const s of data.sessions.values()) {
      for (let own = matchEntry(s.addons, shared); own; own = matchEntry(s.addons, shared)) {
        const values = Object.entries({ ...own.params, ...s.params[own.id] }).filter(([k, v]) => shared.params[k] !== v);
        s.addons.splice(s.addons.indexOf(own), 1);
        delete s.params[own.id];
        if (values.length) s.params[shared.id] = Object.fromEntries(values);
        s.order = cleanOrder(s.order.map((id) => (id === own.id ? shared.id : id)));
        moved = true;
      }
    }
    return moved;
  }

  // Adds the add-on of another entry to `scope`. The values come from the caller, because one session's are wrong in another.
  function copyTo(scope, id, { params, fromSessions } = {}) {
    reload();
    const from = stored().find((e) => e.id === id);
    if (!from) return null;
    const { id: _id, params: _params, addedAt: _addedAt, ...fields } = from;
    return add(scope, { ...fields, params, fromSessions });
  }

  // A global id needs no session. Null when `sid` sees no such add-on.
  function locate(sid, id) {
    const shared = data.global.find((e) => e.id === id);
    if (shared) return { addon: shared, list: data.global, scope: 'global' };
    const own = data.sessions.get(sid)?.addons;
    const addon = own?.find((e) => e.id === id);
    return addon ? { addon, list: own, scope: sid } : null;
  }

  // Returns the removed entry with its scope, or null.
  function remove(sid, id) {
    reload();
    const at = locate(sid, id);
    if (!at) return null;
    const { addon, list: from, scope } = at;
    from.splice(from.indexOf(addon), 1);
    const holders = scope === 'global' ? [...data.sessions.values()] : [data.sessions.get(sid)];
    for (const s of holders) delete s.params[id];
    if (scope !== 'global') touch(sid, holders[0]);
    write();
    return { addon, scope };
  }

  // Returns the entry in its new place with its scope, or null.
  function move(sid, id, place) {
    checkPlace(place);
    reload();
    const at = locate(sid, id);
    if (!at) return null;
    const { addon, scope } = at;
    if (addon.place !== place) {
      addon.place = place;
      if (scope !== 'global') touch(sid, data.sessions.get(sid));
      write();
    }
    return { addon: copy(addon), scope };
  }

  // Sets this session's values for the add-on's params. Returns null when the session sees no such add-on.
  function setParams(sid, id, params) {
    const clean = cleanParams(params, { allowEmpty: true });
    reload();
    const s = session(sid);
    if (!data.global.some((e) => e.id === id) && !s.addons.some((e) => e.id === id)) return null;
    const next = { ...s.params[id], ...clean };
    for (const [k, v] of Object.entries(next)) if (!v) delete next[k];
    if (Object.keys(next).length) s.params[id] = next;
    else delete s.params[id];
    touch(sid, s);
    write();
    return list(sid);
  }

  // Returns how many sessions went; writes only when one did. Global entries never expire, and a
  // session with an add-on goes only with its transcript or past the cap.
  function prune({ known, maxAgeMs }) {
    reload();
    let removed = pruneMap(data.sessions, (s) => s.updatedAt, {
      known,
      maxAgeMs: (s) => (s.addons.length ? Infinity : maxAgeMs),
      now: now(),
    });
    const over = [...data.sessions].sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(MAX_SESSIONS);
    for (const [sid] of over) data.sessions.delete(sid);
    removed += over.length;
    if (removed) write();
    return removed;
  }

  // Every entry as {addon, scope}, scope being 'global' or the session id; ids are unique across scopes.
  const entries = () => [
    ...data.global.map((e) => ({ addon: copy(e), scope: 'global' })),
    ...[...data.sessions].flatMap(([sid, s]) => s.addons.map((e) => ({ addon: copy(e), scope: sid }))),
  ];

  // The entry as `{id, title, addedAt, contract}` with its compiled contract, null when the relay is off for it.
  // Null when the session has no such add-on.
  function relayEntry(id, sid) {
    const e = locate(sid, id)?.addon;
    return e ? { id: e.id, title: e.title, addedAt: e.addedAt, contract: contractOf(e) } : null;
  }

  const find = (id) => entries().find((x) => x.addon.id === id) ?? null;

  return { list, find, relayEntry, entries, add, copyTo, remove, move, setParams, setOrder, prune, reload };
}

module.exports = { createAddonStore, sampleUrl, maskLiterals, matchEntry, neededParams, fillAgent, MAX_ADDONS, MAX_SESSIONS, PLACES };
