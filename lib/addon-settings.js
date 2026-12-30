// The saved values of the add-ons' settings, by scope, then by the key of the add-on. They are not part of an installation,
// so they stay when an add-on is removed and added again. They have a file of their own because a board from
// before them writes `addons.json` with only the keys it knows. A scope is 'global', a session id or `{project: <folder>}`, as in lib/addons.js.

const { isObject } = require('./addon-contract');
const { httpError } = require('./http-error');
const { pruneMap } = require('./retention');
const { allowsScope, settingDefault, settingValueError } = require('./settings-schema');
const { normalizeProjectPath } = require('../public/project-match');

const MAX_SESSIONS = 500;
const MAX_PROJECTS = 500;
const SCOPE_TEXT = { session: 'this session', project: 'this project', global: 'every session' };

const kindOf = (scope) => (scope === 'global' ? 'global' : scope?.project ? 'project' : 'session');

function cleanValues(raw) {
  const out = {};
  for (const [addon, values] of Object.entries(isObject(raw) ? raw : {})) {
    const kept = Object.entries(isObject(values) ? values : {}).filter(([, v]) => ['string', 'boolean'].includes(typeof v?.value));
    if (kept.length) out[addon] = Object.fromEntries(kept.map(([name, { value, by }]) => [name, { value, by: by === 'agent' ? 'agent' : 'user' }]));
  }
  return out;
}

function cleanData(raw) {
  const data = { global: cleanValues(raw?.global), projects: new Map(), sessions: new Map() };
  for (const p of Array.isArray(raw?.projects) ? raw.projects : []) {
    if (typeof p?.path === 'string' && p.path) data.projects.set(normalizeProjectPath(p.path), { path: p.path, values: cleanValues(p.values) });
  }
  for (const [sid, s] of Object.entries(isObject(raw?.sessions) ? raw.sessions : {})) {
    if (Number.isFinite(s?.updatedAt)) data.sessions.set(sid, { updatedAt: s.updatedAt, values: cleanValues(s.values) });
  }
  return data;
}

const toFile = (data) => ({ version: 1, global: data.global, projects: [...data.projects.values()], sessions: Object.fromEntries(data.sessions) });

// The text of the command line for a boolean, as the value it means.
const parsed = (setting, value) => (setting.type === 'boolean' && ['true', 'false'].includes(value) ? value === 'true' : value);

/**
 * The checked values of `raw` for `scope`. A null one clears the setting there.
 * @param {object[]} settings the add-on's list
 */
function checkedValues(settings, raw, scope) {
  if (raw == null) return {};
  if (!isObject(raw)) throw httpError(400, 'The values must be an object', 'bad_setting');
  const kind = kindOf(scope);
  const out = {};
  for (const [name, given] of Object.entries(raw)) {
    const setting = settings.find((s) => s.key === name);
    if (!setting) {
      const names = settings.map((s) => s.key).join(', ');
      throw httpError(400, `There is no setting ${name}. ${names ? `The add-on has: ${names}` : 'The add-on has no settings'}`, 'unknown_setting');
    }
    if (!allowsScope(setting, kind)) {
      throw httpError(400, `${name} cannot be set for ${SCOPE_TEXT[kind]}, only for ${setting.scopes.map((s) => SCOPE_TEXT[s]).join(' or ')}`, 'bad_scope');
    }
    if (given === '' || given === null) {
      out[name] = null;
      continue;
    }
    const value = parsed(setting, given);
    const error = settingValueError(setting, value);
    if (error) throw httpError(400, `${setting.label} ${error}`, 'bad_setting');
    out[name] = value;
  }
  return out;
}

/** @param {{load: Function, save: Function, now?: () => number}} o `load` and `save` as for createAddonStore */
function createSettingValues({ load, save, now = Date.now }) {
  let data = cleanData(null);
  let saved = JSON.stringify(toFile(data));

  // True when the values changed.
  function reload() {
    const raw = load();
    if (raw === undefined) return false;
    data = cleanData(raw);
    const next = JSON.stringify(toFile(data));
    if (next === saved) return false;
    saved = next;
    return true;
  }

  // True when there was a change to save.
  function write() {
    const file = toFile(data);
    const next = JSON.stringify(file);
    if (next === saved) return false;
    save(file);
    saved = next;
    return true;
  }

  function at(scope) {
    const kind = kindOf(scope);
    if (kind === 'global') return data.global;
    return (kind === 'project' ? data.projects.get(normalizeProjectPath(scope.project)) : data.sessions.get(scope))?.values ?? {};
  }

  function store(scope, values) {
    const kind = kindOf(scope);
    if (kind === 'global') {
      data.global = values;
      return;
    }
    const map = kind === 'project' ? data.projects : data.sessions;
    const id = kind === 'project' ? normalizeProjectPath(scope.project) : scope;
    if (!Object.keys(values).length) {
      map.delete(id);
      return;
    }
    if (kind === 'project' && !map.has(id) && map.size >= MAX_PROJECTS) throw httpError(409, `At most ${MAX_PROJECTS} projects have values for add-ons`, 'setting_limit');
    map.set(id, kind === 'project' ? { path: map.get(id)?.path ?? scope.project, values } : { updatedAt: now(), values });
  }

  // An agent does not change what the user set at the same scope.
  function refuseOverUser(scope, addon, values) {
    const own = at(scope)[addon];
    const held = Object.keys(values).find((name) => own?.[name]?.by === 'user' && own[name].value !== values[name]);
    if (!held) return;
    throw httpError(
      409,
      `The user set ${held} to ${JSON.stringify(own[held].value)} for ${SCOPE_TEXT[kindOf(scope)]}, so nothing changed. Use --force only when the user asked for this change`,
      'user_value',
    );
  }

  // Changes memory only; `write` saves it. `values` come from `checkedValues`. The user asked for a change with `force`, so it is the user's.
  function set(scope, addon, values, { by, force = false }) {
    if (!Object.keys(values).length) return;
    if (by === 'agent' && !force) refuseOverUser(scope, addon, values);
    const owner = force ? 'user' : by;
    const all = at(scope);
    const next = { ...all[addon] };
    for (const [name, value] of Object.entries(values)) {
      if (value === null) delete next[name];
      else if (next[name]?.value !== value || owner === 'user') next[name] = { value, by: owner };
    }
    const { [addon]: _old, ...rest } = all;
    store(scope, Object.keys(next).length ? { ...rest, [addon]: next } : rest);
  }

  /**
   * Each setting with its saved value in each scope it can have one, the closest first.
   * @returns {Object<string, Object<string, {value: string|boolean, by: string, error?: string}>>} `error` says why the setting no longer takes the value
   */
  function layers(settings, addon, { sid, folder }) {
    const places = [sid, folder && { project: folder }, 'global'].filter(Boolean).map((scope) => ({ kind: kindOf(scope), values: at(scope)[addon] ?? {} }));
    return Object.fromEntries(
      settings.map((s) => {
        const saved = places.filter(({ kind, values }) => values[s.key] && allowsScope(s, kind));
        return [
          s.key,
          Object.fromEntries(
            saved.map(({ kind, values }) => {
              const error = settingValueError(s, values[s.key].value);
              return [kind, { ...values[s.key], ...(error && { error }) }];
            }),
          ),
        ];
      }),
    );
  }

  /**
   * Each setting with the value in use. A saved value that its setting no longer allows is skipped.
   * @returns {Object<string, {value: string|boolean, from: string|null, by?: string}>} `from` is the scope, 'default', or null for no value
   */
  function resolve(settings, addon, where, saved = layers(settings, addon, where)) {
    return Object.fromEntries(
      settings.map((s) => {
        const used = Object.entries(saved[s.key]).find(([, v]) => !v.error);
        if (used) return [s.key, { ...used[1], from: used[0] }];
        return [s.key, { value: settingDefault(s), from: s.default === undefined ? null : 'default' }];
      }),
    );
  }

  /** As `prune` of lib/addons.js: `keeps` says that the session still has its add-ons or its order, so its values stay. Returns how many sessions went. */
  function prune({ known, maxAgeMs, keeps }) {
    return pruneMap(data.sessions, (s) => s.updatedAt, { known, maxAgeMs: (_, sid) => (keeps(sid) ? Infinity : maxAgeMs), now: now(), max: MAX_SESSIONS });
  }

  return { reload, write, set, layers, resolve, prune };
}

module.exports = { SCOPE_TEXT, checkedValues, createSettingValues, kindOf };
