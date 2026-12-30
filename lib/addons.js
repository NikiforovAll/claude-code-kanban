// Add-ons: web pages on the rail beside the embedded terminal, or in a tab of the session's tab row
// (`place`; an entry without one is on the rail). A global entry shows in every session, a project entry in the sessions of one project;
// a session's entries expire with the session (docs/retention.md).
// Project entries are only here, never in a file of the repo: an add-on starts a server, so a cloned repo must not bring one.
// The file is shared by every board process on the config dir and the CLI, as panes.json is.

const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { PLACEHOLDER, sampleUrl, addressOf, targetOf, isPort, sameStart } = require('./addon-address');
const { compileContract, createContractCache } = require('./addon-contract');
const { isSvgFile, svgError } = require('./addon-icon');
const { readAddonManifest } = require('./addon-manifest');
const { checkedValues, createSettingValues, kindOf } = require('./addon-settings');
const { isContained } = require('./contain');
const { httpError } = require('./http-error');
const { isLoopbackAddress } = require('./net-guard');
const { oneLine } = require('./one-line');
const { pruneMap } = require('./retention');
const { BOARD_KEYS, SCOPES, allowsScope, settingsError } = require('./settings-schema');
const { normalizeProjectPath } = require('../public/project-match');

const MAX_ADDONS = 20;
const MAX_TITLE = 100;
const MAX_ICON = 2;
const MAX_RUN = 1000;
const MAX_AGENT = 600;
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// The rail order holds add-on and docked pane ids, which the store does not check: the board puts
// the rest of the rail after the listed ids, so an id that is gone costs nothing.
const MAX_ORDER = 100;
const MAX_RAIL_ID = 16;
const PLACES = ['rail', 'pane'];
const MAX_SESSIONS = 500;
const MAX_PROJECTS = 100;

function checkPlace(place) {
  if (!PLACES.includes(place)) throw httpError(400, `place must be ${PLACES.join(' or ')}`, 'bad_place');
  return place;
}

const cleanOrder = (raw) =>
  [...new Set((Array.isArray(raw) ? raw : []).filter((id) => typeof id === 'string' && id && id.length <= MAX_RAIL_ID))].slice(0, MAX_ORDER);

const placeholders = (url) => [...url.matchAll(PLACEHOLDER)].map((m) => m[1]);
// The placeholders of `url` that the board does not fill itself.
const settingNames = (url) => [...new Set(placeholders(url))].filter((name) => !BOARD_KEYS.includes(name));
// The `agent` text with the placeholders that have a value filled; any other brace stays as written.
const fillAgent = (text, values) => text.replace(PLACEHOLDER, (m, k) => values[k] ?? m);
// The placeholders as they are, and `<value>` for each text between them.
const maskLiterals = (text) => {
  const literals = text.split(PLACEHOLDER).filter((_, i) => i % 2 === 0).map((t) => t && '<value>');
  const names = placeholders(text);
  return literals.map((t, i) => t + (i < names.length ? `{${names[i]}}` : '')).join('');
};

// The entry that an add with this URL and key updates.
const matchEntry = (entries, { url, key }) => (key && entries.find((e) => e.key === key)) || entries.find((e) => e.url === url && !(key && e.key));

function checkSettings(settings, key) {
  const error = settingsError(settings, { addon: true });
  if (error) throw httpError(400, error, 'bad_settings');
  if (settings.length && !key) throw httpError(400, 'settings need a key, which their values are saved under', 'bad_settings');
}

// Returns the URL with each placeholder filled by `x`, for the syntax and origin checks.
function checkAddonUrl(url, settings) {
  if (typeof url !== 'string' || !url) throw httpError(400, 'url is required', 'bad_url');
  const unknown = settingNames(url).find((name) => !settings.some((s) => s.key === name));
  if (unknown !== undefined) {
    throw httpError(400, `{${unknown}} in the url is not in the "settings" of its addon.json, and not one of {${BOARD_KEYS.join('}, {')}}`, 'unknown_setting');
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

const ICON_FIELDS = ['icon', 'iconSvg', 'iconFile'];

// The icon fields of an entry, or null for none. The path of an SVG file with no text, as an older CLI sends it, is not an icon.
function cleanIcon({ icon, iconSvg, iconFile }) {
  if (iconSvg != null) {
    const error = svgError(iconSvg);
    if (error) throw httpError(400, `The icon ${error}`, 'bad_icon');
    return { iconSvg, iconFile: oneLine(iconFile, MAX_TITLE) || 'icon.svg' };
  }
  const glyph = isSvgFile(icon) ? '' : [...oneLine(icon, 16)].slice(0, MAX_ICON).join('');
  return glyph ? { icon: glyph } : null;
}

// A compile takes some ms, and a refresh checks one contract for each entry of its folder.
const goodContracts = new WeakSet();

function checkContract(contract) {
  if (goodContracts.has(contract)) return;
  compileContract(contract);
  goodContracts.add(contract);
}

function checkDetails({ url, title, icon, iconSvg, iconFile, run, cwd, key, agent, contract, settings = [] }, isOwnOrigin) {
  checkSettings(settings, key);
  const sample = checkAddonUrl(url, settings);
  if (isOwnOrigin(sample)) throw httpError(400, 'An add-on cannot show the board or the hub itself', 'own_origin');
  const start = cleanRun(run, cwd, sample, key);
  const usage = cleanAgent(agent);
  if (contract !== undefined) checkContract(contract);
  const look = cleanIcon({ icon, iconSvg, iconFile });
  return { url, title: oneLine(title, MAX_TITLE) || new URL(sample).host, ...look, ...start, ...(usage && { agent: usage }), ...(contract !== undefined && { contract }), ...(settings.length && { settings }) };
}

// What a user can give in place of the manifest's. `own` of an entry names the ones it has, and an update keeps them.
const OWN_FIELDS = { title: ['title'], icon: ICON_FIELDS };

function copyFields(to, from, names) {
  for (const k of names) {
    delete to[k];
    if (k in from) to[k] = from[k];
  }
}

// The new details of `entry`, with the title and the icon that it owns. `given` names the ones that `details` brings by hand;
// `keepIcon` keeps the entry's icon without making it the entry's own.
function withOwn(details, entry, { given = [], keepIcon = false } = {}) {
  const next = { ...details };
  const names = Object.keys(OWN_FIELDS);
  const own = names.filter((name) => given.includes(name) || (Array.isArray(entry.own) && entry.own.includes(name)));
  for (const name of names) {
    if (!given.includes(name) && (own.includes(name) || (name === 'icon' && keepIcon))) copyFields(next, entry, OWN_FIELDS[name]);
  }
  return { ...next, ...(own.length && { own }) };
}

// The `port` field that keeps an entry's address when the port in its author's URL changes, so the page keeps its browser storage.
// A new entry gets the address of the entry whose server it shares in the same way.
function keptPort(entry, details) {
  if (entry.port) return { port: entry.port };
  const old = entry.run && targetOf(entry)?.port;
  return old && details.run && old !== targetOf(details)?.port ? { port: old } : {};
}

// An entry with a key after an update: all that the entry owns stays.
const updatedEntry = (entry, details, options) => ({
  id: entry.id,
  key: entry.key,
  ...withOwn(details, entry, options),
  ...keptPort(entry, details),
  place: entry.place,
  addedAt: entry.addedAt,
});

const sameFolder = (a, b) => isContained(a, b) && isContained(b, a);

const emptyData = () => ({ nextId: 1, global: [], projects: new Map(), sessions: new Map() });

const NO_FILE = { load: () => undefined, save: () => {} };

const isEntry = (e) => e && typeof e.id === 'string' && typeof e.url === 'string' && typeof e.title === 'string';

function cleanData(raw) {
  const data = emptyData();
  if (!raw || typeof raw !== 'object') return data;
  const ids = new Set();
  const keep = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((e) => isEntry(e) && !ids.has(e.id) && ids.add(e.id))
      .slice(0, MAX_ADDONS)
      .map(({ params: _params, ...entry }) => {
        if (entry.settings !== undefined && settingsError(entry.settings, { addon: true })) delete entry.settings;
        if (!PLACES.includes(entry.place)) entry.place = 'rail';
        if (!isPort(entry.port)) delete entry.port;
        return entry;
      });
  data.global = keep(raw.global);
  for (const p of Array.isArray(raw.projects) ? raw.projects : []) {
    if (typeof p?.path !== 'string' || !p.path || data.projects.has(normalizeProjectPath(p.path))) continue;
    const addons = keep(p.addons);
    if (addons.length) data.projects.set(normalizeProjectPath(p.path), { path: p.path, addons });
  }
  for (const [sid, s] of Object.entries(raw.sessions || {})) {
    if (!s || !Number.isFinite(s.updatedAt)) continue;
    data.sessions.set(sid, {
      addons: keep(s.addons),
      updatedAt: s.updatedAt,
      order: cleanOrder(s.order),
    });
  }
  const maxId = Math.max(0, ...[...ids].map((id) => Number(id.slice(1)) || 0));
  data.nextId = Math.max(Number.isInteger(raw.nextId) ? raw.nextId : 1, maxId + 1);
  return data;
}

const toFile = (data) => ({ version: 1, nextId: data.nextId, global: data.global, sessions: Object.fromEntries(data.sessions) });
const toProjectFile = (data) => ({ version: 1, projects: [...data.projects.values()] });

/**
 * @param {object} o
 * @param {() => object|null|undefined} o.load the file's JSON, null when there is none, or undefined
 *   when it has not changed since the last load or save
 * @param {(data: object) => void} o.save
 * @param {{load: Function, save: Function}} [o.projectFile] as `load` and `save`, for the project entries. They have their own
 *   file because a board from before them writes `addons.json` with only the keys it knows.
 * @param {{load: Function, save: Function}} [o.settingsFile] as `load` and `save`, for the values of the settings (lib/addon-settings.js)
 * @param {(sid: string) => string|null} [o.projectOf] the folder of the project that the sidebar shows the session in
 * @param {() => void} [o.onValues] called in its place when only values of settings changed
 * @param {(all: object[]) => void} [o.onChange] called with every entry, global, then each project's and each session's, after
 *   a write and after a reload that changed something; the entries are the store's own, to read only
 * @param {(moves: {sid: string|null, from: object, to: object}[]) => void} [o.onMove] called after a write that took entries into
 *   a wider one: each old entry with its session, or null for a project's, and the entry that took its place
 * @param {(url: string) => boolean} [o.isOwnOrigin] true for a URL on the board's or the hub's origin
 * @param {(dir: string) => object} [o.readManifest] the addon.json of a folder as the fields of `add`; throws when it is not usable
 */
function createAddonStore({ load, save, projectFile = NO_FILE, settingsFile = NO_FILE, projectOf = () => null, onChange = () => {}, onValues = () => {}, onMove = () => {}, isOwnOrigin = () => false, readManifest = readAddonManifest, now = Date.now, log = console.warn }) {
  let data = emptyData();
  let saved = '';
  let savedProjects = '';

  const contractOf = createContractCache(log);
  const values = createSettingValues({ ...settingsFile, now });

  // Each list of entries with its scope: 'global', 'project' (with the folder in `project`) or the session id.
  const places = () => [
    { list: data.global, scope: 'global', save: saveMain },
    ...[...data.projects.values()].map((p) => ({ list: p.addons, scope: 'project', project: p.path, save: saveProjects })),
    ...[...data.sessions].map(([sid, s]) => ({ list: s.addons, scope: sid, save: saveMain })),
  ];

  const stored = () => places().flatMap((p) => p.list);
  const changed = () => onChange(stored());

  // No list carries the contract; `relay` says that there is one.
  const copy = ({ contract, ...e }) => ({ ...e, ...(contract !== undefined && { relay: true }) });

  // An entry as the page and the command line get it: `url` is the address with the port in use and the values of the settings, and
  // `authorUrl` the one of its author when the port differs. `values` has each setting's value and where it comes from, and `needs`
  // the names with no value that the add-on cannot do without.
  const shown = (e, where) => {
    const address = addressOf(e);
    const names = settingNames(e.url);
    const about = e.settings || names.length ? settingsIn(e, where) : null;
    const url = about ? address.replace(PLACEHOLDER, (m, k) => (BOARD_KEYS.includes(k) ? m : encodeURIComponent(about.values[k]?.value ?? ''))) : address;
    return { ...copy(e), url, ...(address !== e.url && { authorUrl: e.url }), ...about };
  };

  // An entry from before settings can have a name in its URL that no setting declares.
  function settingsIn(e, { sid = null, folder = null }) {
    const settings = e.settings ?? [];
    const layers = values.layers(settings, e.key, { sid, folder });
    const found = values.resolve(settings, e.key, { sid, folder }, layers);
    const needs = [...settings.filter((s) => s.required && found[s.key].from === null).map((s) => s.key), ...settingNames(e.url).filter((name) => !found[name])];
    return { values: found, layers, ...(needs.length && { needs }) };
  }

  const whereOf = (scope) => (scope === 'global' ? {} : scope?.project ? { folder: scope.project } : { sid: scope, folder: projectOf(scope) });

  function reload() {
    const newValues = values.reload();
    const raw = load();
    const rawProjects = projectFile.load();
    if (raw === undefined && rawProjects === undefined) {
      if (newValues) onValues();
      return;
    }
    const { projects } = rawProjects === undefined ? toProjectFile(data) : (rawProjects ?? {});
    data = cleanData({ ...(raw === undefined ? toFile(data) : raw), projects });
    const next = JSON.stringify(toFile(data));
    const nextProjects = JSON.stringify(toProjectFile(data));
    if (next === saved && nextProjects === savedProjects) {
      if (newValues) onValues();
      return;
    }
    saved = next;
    savedProjects = nextProjects;
    changed();
  }
  reload();

  // `projectsFirst` is for a write that takes entries into a project. The file that gains an entry is written before the one
  // that loses it, so a failure between them leaves the add-on in both and not in neither.
  function write({ projectsFirst = false } = {}) {
    values.write();
    for (const part of projectsFirst ? [saveProjects, saveMain] : [saveMain, saveProjects]) part();
    changed();
  }

  function saveMain() {
    const file = toFile(data);
    const next = JSON.stringify(file);
    if (next === saved) return;
    save(file);
    saved = next;
  }

  function saveProjects() {
    const file = toProjectFile(data);
    const next = JSON.stringify(file);
    if (next === savedProjects) return;
    projectFile.save(file);
    savedProjects = next;
  }

  const session = (sid) => data.sessions.get(sid) || { addons: [], updatedAt: 0, order: [] };

  function touch(sid, s) {
    s.updatedAt = now();
    data.sessions.set(sid, s);
  }

  const projectAt = (folder) => (folder ? data.projects.get(normalizeProjectPath(folder)) : undefined);
  const projectOfSession = (sid) => (data.projects.size && sid ? projectAt(projectOf(sid)) : undefined);

  // `projectPath` is null when the session's project is not known. `folder` names a project with no session.
  function list(sid, folder = sid && projectOf(sid)) {
    const s = sid ? session(sid) : null;
    const projectPath = folder || null;
    // A session can get its own entry before its project is known. Its own one shows then. An older
    // board can add globally what a project has.
    const shared = projectAt(projectPath)?.addons ?? [];
    const show = (e) => shown(e, { sid, folder: projectPath });
    return {
      global: data.global.map(show),
      project: shared.filter((a) => !matchEntry(data.global, a) && !(s && matchEntry(s.addons, a))).map(show),
      projectPath,
      session: s ? s.addons.map(show) : [],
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

  // The entry whose server a new entry shares, or that it takes the place of. Entries from before `port` can start one server on two ports.
  function portDonor({ url, key, run, cwd }, fromSessions) {
    const all = stored().filter((e) => e.run);
    const same = all.filter((e) => sameStart(e, { run, cwd }));
    const { port } = targetOf({ url }) ?? {};
    return same.find((e) => targetOf(e)?.port === port) ?? same[0] ?? all.find((e) => key && e.key === key && (fromSessions || e.cwd === cwd));
  }

  // What `ports.claim` (lib/addon-ports.js) needs for an add that makes an entry with a server of its own, else null. Throws as `add` does.
  function needsPort(scope, { set, fromSessions, existing, ...fields }) {
    if (!fields.run || existing) return null;
    const details = checkDetails(fields, isOwnOrigin);
    if (targetOf({ ...details, port: 1 })?.port !== 1) return null;
    reload();
    const addons = scope === 'global' ? data.global : scope?.project ? (projectAt(scope.project)?.addons ?? []) : session(scope).addons;
    if (matchEntry(addons, fields)) return null;
    refuseMissing(scope, fields, checkedValues(fields.settings ?? [], set, scope));
    if (portDonor(fields, fromSessions)) return null;
    return { key: fields.key, run: details.run, cwd: details.cwd, title: details.title, url: details.url };
  }

  // The title of an add-on with a server on `port`, or null. `except` is an entry whose own server does not count.
  const portUser = (port, except) => stored().find((e) => e.run && targetOf(e)?.port === port && !(except && sameStart(e, except)))?.title ?? null;

  // Moves the entries that share the server of `id` to `port`. Null when there is no such entry.
  function setPort(id, port) {
    reload();
    const entry = stored().find((e) => e.id === id);
    if (!entry?.run) return null;
    const old = targetOf(entry)?.port;
    for (const e of stored()) if (sameStart(e, entry) && targetOf(e)?.port === old) e.port = port;
    write();
    return shown(entry, {});
  }

  // The required settings that a new entry in `scope` needs a value for. One that cannot have a value there does not count.
  function missingAt(scope, { key, settings = [] }) {
    const required = settings.filter((s) => s.required && allowsScope(s, kindOf(scope)));
    if (!required.length) return [];
    const found = values.resolve(required, key, whereOf(scope));
    return required.filter((s) => found[s.key].from === null);
  }

  function refuseMissing(scope, addon, given) {
    const missing = missingAt(scope, addon).find((s) => !given[s.key]);
    if (missing) throw httpError(400, `${missing.label} has no value: pass --set ${missing.key}=<value>`, 'missing_setting');
  }

  // The same URL added again in the same scope updates its entry with the title, icon and
  // run it is given, and keeps the rest, so a repeated bare add is harmless. `scope` is 'global', a session id or `{project: <folder>}`.
  // A `key` (an installer's name for the entry, such as a manifest id) finds the entry instead,
  // else the entry with the same URL, and the add replaces its fields: an update keeps the id and,
  // unless it names one, the place. `defaultPlace` counts only for a new entry, so it never undoes a move.
  // `fromSessions` (global and project) takes the add-on's narrower entries off in the same write, so no session shows it twice.
  // `set` has values for the settings, saved for this scope as `by` ('user' or 'agent'): see `setValues`.
  // `existing`, for the global scope, only updates: with no such entry it changes nothing and returns null.
  // `iconSvg` is the text of the file `iconFile`. An entry has it in place of `icon`, so a board that does not know it shows the first letter.
  // `port` is the one claimed for a new entry. An entry that is there keeps its own, and one that shares a server takes that one's.
  // With a key, `own` lists 'title' and 'icon' when the user gave them by hand, and `keepIcon` says that the manifest's icon file is not usable.
  function add(scope, { url, title, icon, iconSvg, iconFile, settings, set, by = 'user', force = false, run, cwd, key, place, defaultPlace = 'rail', agent, contract, own = [], keepIcon = false, fromSessions = false, existing = false, port }) {
    if (key != null && (typeof key !== 'string' || !KEY.test(key))) throw httpError(400, `Bad key: ${key}`, 'bad_key');
    if (place != null) checkPlace(place);
    checkPlace(defaultPlace);
    if (existing) {
      reload();
      if (!matchEntry(data.global, { url, key })) return null;
    }
    const details = checkDetails({ url, title, icon, iconSvg, iconFile, run, cwd, key, agent, contract, settings }, isOwnOrigin);
    const given = checkedValues(details.settings ?? [], set, scope);
    const isGlobal = scope === 'global';
    const folder = scope?.project;
    const isSession = !isGlobal && !folder;
    if (fromSessions && isSession) throw httpError(400, 'Only a global or a project add moves the session entries', 'bad_scope');
    const hasLook = ICON_FIELDS.some((k) => k in details);
    const hasTitle = !!oneLine(title, MAX_TITLE);
    const givenLook = [...(hasTitle ? ['title'] : []), ...(hasLook ? ['icon'] : [])].filter((name) => key && Array.isArray(own) && own.includes(name));
    reload();
    const s = isSession ? session(scope) : null;
    const project = folder ? (projectAt(folder) ?? { path: folder, addons: [] }) : null;
    const { addons } = s ?? project ?? { addons: data.global };
    // An add with no `run` can have the address that the board printed. With one, it is another add-on whose author chose that port.
    const found = matchEntry(addons, { url, key }) ?? (key || run ? undefined : addons.find((e) => addressOf(e) === url));
    if (found) {
      let next = found;
      if (key) next = updatedEntry({ ...found, key }, details, { given: givenLook, keepIcon });
      else {
        next = { ...found };
        if (hasTitle) next.title = details.title;
        if (hasLook) copyFields(next, details, ICON_FIELDS);
        if (details.agent) next.agent = details.agent;
        if (contract !== undefined) next.contract = contract;
        if (details.run) {
          next.run = details.run;
          if (details.cwd) next.cwd = details.cwd;
          else delete next.cwd;
        }
      }
      if (place) next.place = place;
      const updated = !isDeepStrictEqual(next, found);
      values.set(scope, key, given, { by, force });
      const moves = fromSessions ? takeNarrower(next, project) : [];
      if (updated || moves.length) {
        addons[addons.indexOf(found)] = next;
        if (s) touch(scope, s);
        write({ projectsFirst: !!project });
        if (moves.length) onMove(moves);
      } else if (values.write()) onValues();
      return { addon: shown(next, whereOf(scope)), added: false, updated };
    }
    if (addons.length >= MAX_ADDONS) throw httpError(409, `At most ${MAX_ADDONS} add-ons ${isGlobal ? 'are global' : folder ? 'per project' : 'per session'}`, 'addon_limit');
    if (project && !addons.length && data.projects.size >= MAX_PROJECTS) throw httpError(409, `At most ${MAX_PROJECTS} projects have add-ons`, 'addon_limit');
    refuseDouble({ url, key }, { sid: s && scope, project, fromSessions });
    refuseMissing(scope, { key, settings }, given);
    const donor = details.run && portDonor({ ...details, key }, fromSessions);
    const ownPort = donor ? keptPort(donor, details) : details.run && isPort(port) ? { port } : {};
    const addon = { id: `a${data.nextId++}`, ...(key && { key }), ...withOwn(details, {}, { given: givenLook }), ...ownPort, place: place ?? defaultPlace, addedAt: now() };
    values.set(scope, key, given, { by, force });
    addons.push(addon);
    if (project) data.projects.set(normalizeProjectPath(folder), project);
    const moves = fromSessions ? takeNarrower(addon, project) : [];
    if (s) touch(scope, s);
    write({ projectsFirst: !!project });
    if (moves.length) onMove(moves);
    return { addon: shown(addon, whereOf(scope)), added: true };
  }

  /**
   * Brings entries up to date with the addon.json in their folder, in every scope. An entry keeps its id, folder, place
   * and own title and icon; one whose new details are not usable stays as it is. It adds no entry.
   * @param {object} [o]
   * @param {string} [o.key] only the add-on with this key
   * @param {string} [o.dir] only the entries of this folder. An entry with the key and no folder gets it with `noRun: 'all'`.
   * @param {'skip'|'safe'|'all'} [o.noRun] the entries with no start command: none of them, the ones that would not get one, or
   *   all. A start command runs code, so `all` is only for an action of the user that allows it.
   * @returns {{updated: string[], problems: {key: string, reason: string, id?: string, scope?: string, project?: string}[], icons: {key: string, reason: string}[]}}
   *   `updated` has the ids. A problem with no `id` is one of the whole add-on. Throws when a file cannot be written.
   */
  function refresh({ key, dir, noRun = 'skip' } = {}) {
    reload();
    const problems = [];
    const folders = new Map();
    const read = (folder) => {
      if (!folders.has(folder)) folders.set(folder, readFolder(folder));
      return folders.get(folder);
    };
    const changes = new Map([[saveMain, []], [saveProjects, []]]);
    for (const { list, scope, project, save } of places()) {
      for (const [i, entry] of list.entries()) {
        const folder = entry.cwd || (noRun === 'all' && dir);
        if (!entry.key || (key && entry.key !== key) || (noRun === 'skip' && !entry.run) || typeof folder !== 'string') continue;
        const { next, reason, ofEntry } = dir && folder !== dir && !sameFolder(folder, dir)
          ? { reason: `it runs from another folder, ${folder}`, ofEntry: true }
          : fromManifest(entry, folder, read(folder), noRun);
        if (reason) {
          const problem = { key: entry.key, reason, ...(ofEntry && { id: entry.id, scope, ...(project && { project }) }) };
          if (!problems.some((p) => isDeepStrictEqual(p, problem))) problems.push(problem);
        } else if (!isDeepStrictEqual(next, entry)) changes.get(save).push({ list, i, entry, next });
      }
    }
    const icons = [...folders.values()].filter(({ manifest }) => manifest?.iconError).map(({ manifest }) => ({ key: manifest.key, reason: manifest.iconError }));
    return { updated: replaceEntries(changes), problems, icons };
  }

  // The entry with the details of the manifest as `next`, or the `reason` that they are not usable: `ofEntry` when it is about this entry only.
  function fromManifest(entry, folder, { manifest, error }, noRun) {
    if (error) return { reason: error };
    if (manifest.key !== entry.key) return { reason: `the addon.json in ${folder} has the id ${manifest.key}` };
    if (noRun === 'safe' && !entry.run && manifest.run) return { reason: 'its addon.json now has a start command. Add it again with its folder', ofEntry: true };
    try {
      const details = { ...checkDetails(manifest, isOwnOrigin), cwd: folder };
      return { next: updatedEntry(entry, details, { keepIcon: !!manifest.iconError }) };
    } catch (e) {
      return { reason: e.message };
    }
  }

  function readFolder(folder) {
    try {
      return { manifest: readManifest(folder) };
    } catch (e) {
      return { error: e.message };
    }
  }

  // Each file is saved on its own. Memory keeps the entries of a file that could not be written as the file has them.
  function replaceEntries(changes) {
    const updated = [];
    let failed = null;
    for (const [save, all] of changes) {
      if (!all.length) continue;
      for (const { list, i, next } of all) list[i] = next;
      try {
        save();
        updated.push(...all.map(({ next }) => next.id));
      } catch (e) {
        failed ??= e;
        for (const { list, i, entry } of all) list[i] = entry;
      }
    }
    if (updated.length) changed();
    if (failed) throw failed;
    return updated;
  }

  // The sessions of the project, or all, that have the add-on. The project of a session costs more than the match.
  const sessionsWith = (addon, project) => {
    const key = project && normalizeProjectPath(project.path);
    const inside = (folder) => !!folder && normalizeProjectPath(folder) === key;
    return [...data.sessions].filter(([sid, s]) => matchEntry(s.addons, addon) && (!project || inside(projectOf(sid))));
  };

  // A new entry in one scope while another one that some session sees has the add-on would show it twice there.
  function refuseDouble(addon, { sid, project, fromSessions }) {
    const has = (x) => x && matchEntry(x.addons, addon);
    const shared = (sid || project) && matchEntry(data.global, addon);
    if (shared) {
      const narrow = sid ? 'this session' : 'one project';
      throw httpError(409, `This add-on is already in every session. To have it in ${narrow} only, first run: claude-code-kanban addon rm ${shared.id}`, 'in_every_session');
    }
    const around = sid && projectOfSession(sid);
    const own = has(around);
    if (own) {
      throw httpError(409, `This add-on is already in every session of the project ${around.path}. To have it in this session only, first run: claude-code-kanban addon rm ${own.id}`, 'in_project');
    }
    if (sid || fromSessions) return;
    const projects = project ? [] : [...data.projects.values()].filter(has).map((p) => p.path);
    const sessions = sessionsWith(addon, project).length;
    if (!projects.length && !sessions) return;
    const holders = [...projects.map((p) => `the project ${p}`), ...(sessions ? [sessions === 1 ? 'one session' : `${sessions} sessions`] : [])];
    throw httpError(409, `This add-on is already in ${holders.join(', ')}. To move it, add --from-sessions`, 'in_sessions');
  }

  // The session keeps the add-on's place in its order.
  const rename = (s, own, shared) => {
    s.order = cleanOrder(s.order.map((id) => (id === own.id ? shared.id : id)));
  };

  // Takes the add-on off the sessions of `project`, or, for a global entry, off every session and project. Returns the moves.
  function takeNarrower(shared, project) {
    const moves = [];
    const take = (sid, addons, onTaken) => {
      for (let own = matchEntry(addons, shared); own; own = matchEntry(addons, shared)) {
        addons.splice(addons.indexOf(own), 1);
        onTaken(own);
        moves.push({ sid, from: own, to: shared });
      }
    };
    // A session with no entry of its own expires by age, so its order starts a new period.
    for (const [sid, s] of sessionsWith(shared, project)) {
      take(sid, s.addons, (own) => {
        rename(s, own, shared);
        touch(sid, s);
      });
    }
    if (project) return moves;
    for (const [key, p] of data.projects) {
      take(null, p.addons, (own) => {
        for (const s of data.sessions.values()) rename(s, own, shared);
      });
      if (!p.addons.length) data.projects.delete(key);
    }
    return moves;
  }

  // Adds the add-on of another entry to `scope`. The values of a session stay with it, because they are wrong in another.
  function copyTo(scope, id, { set, fromSessions } = {}) {
    reload();
    const from = stored().find((e) => e.id === id);
    if (!from) return null;
    const { id: _id, addedAt: _addedAt, ...fields } = from;
    return add(scope, { ...fields, set, fromSessions });
  }

  // A global id needs no session. Null when `sid` sees no such add-on. A project entry has the scope 'project' and its folder in `project`.
  function locate(sid, id) {
    const shared = data.global.find((e) => e.id === id);
    if (shared) return { addon: shared, list: data.global, scope: 'global' };
    const own = data.sessions.get(sid)?.addons;
    const addon = own?.find((e) => e.id === id);
    return addon ? { addon, list: own, scope: sid } : inProject(projectOfSession(sid), id);
  }

  function inProject(project, id) {
    const addon = project?.addons.find((e) => e.id === id);
    return addon ? { addon, list: project.addons, scope: 'project', project: project.path } : null;
  }

  const scopeOf = ({ scope, project }) => ({ scope, ...(project && { project }) });

  // Returns the removed entry with its scope, or null.
  function remove(sid, id, folder) {
    reload();
    const at = locate(sid, id) ?? inProject(projectAt(folder), id);
    if (!at) return null;
    const { addon, list: from, scope, project } = at;
    from.splice(from.indexOf(addon), 1);
    if (project && !from.length) data.projects.delete(normalizeProjectPath(project));
    if (scope !== 'global' && !project) touch(scope, data.sessions.get(scope));
    write();
    return { addon, ...scopeOf(at) };
  }

  // As `remove`, for an entry of any scope.
  function drop(id) {
    reload();
    const at = find(id);
    return at && remove(at.project ? null : at.scope, id, at.project);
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
      if (scope === sid) touch(sid, data.sessions.get(sid));
      write();
    }
    return { addon: shown(addon, { sid, folder: projectOf(sid) }), ...scopeOf(at) };
  }

  /**
   * Sets values of an add-on's settings for this session, its project or every session. '' or null clears one there.
   * @param {string|null} sid the session, or null for every session
   * @param {string} id
   * @param {{scope?: 'session'|'project'|'global', values: object, by?: 'user'|'agent', force?: boolean}} o an agent
   *   needs `force` to change what the user set at the same scope
   * @returns {object|null} as `list`; null when there is no such add-on here
   */
  function setValues(sid, id, { scope = 'session', values: given, by = 'user', force = false }) {
    const folder = sid && projectOf(sid);
    if (!SCOPES.includes(scope)) throw httpError(400, `scope must be ${SCOPES.join(', ')}`, 'bad_scope');
    if (scope === 'session' && !sid) throw httpError(400, 'A value for this session needs a session', 'bad_scope');
    if (scope === 'project' && !folder) throw httpError(409, 'The project of the session is not known yet', 'no_project');
    if (given == null) throw httpError(400, 'values is required', 'bad_setting');
    reload();
    const at = locate(sid, id);
    if (!at) return null;
    const target = scope === 'session' ? sid : scope === 'project' ? { project: folder } : 'global';
    values.set(target, at.addon.key, checkedValues(at.addon.settings ?? [], given, target), { by, force });
    if (values.write()) onValues();
    return list(sid, folder);
  }

  // Returns how many sessions went; writes only when one did. Global and project entries never expire, and a
  // session with an add-on goes only with its transcript or past the cap.
  function prune({ known, maxAgeMs }) {
    reload();
    let removed = pruneMap(data.sessions, (s) => s.updatedAt, {
      known,
      maxAgeMs: (s) => (s.addons.length ? Infinity : maxAgeMs),
      now: now(),
      max: MAX_SESSIONS,
    });
    removed += values.prune({ known, maxAgeMs, keeps: (sid) => data.sessions.has(sid) });
    if (removed) write();
    return removed;
  }

  // Every entry as {addon, scope}, scope being 'global', 'project' (with the folder in `project`) or the session id; ids are unique across scopes.
  const entries = () => places().flatMap(({ list, scope, project }) => list.map((e) => ({ addon: copy(e), scope, ...(project && { project }) })));

  // The entry as `{id, title, addedAt, contract}` with its compiled contract, null when the relay is off for it.
  // Null when the session has no such add-on.
  function relayEntry(id, sid) {
    const e = locate(sid, id)?.addon;
    return e ? { id: e.id, title: e.title, addedAt: e.addedAt, contract: contractOf(e) } : null;
  }

  const find = (id) => entries().find((x) => x.addon.id === id) ?? null;

  const projects = () => [...data.projects.values()].map((p) => p.path);

  return { list, find, relayEntry, entries, projects, needsPort, portUser, setPort, add, refresh, copyTo, remove, drop, move, setValues, missingAt, setOrder, prune, reload };
}

// The result of `refresh` as lines for the user and the log.
const refreshNotes = ({ problems, icons }) => [
  ...problems.map(({ key, reason, id, scope, project }) => {
    const where = scope === 'global' ? 'every session' : project ? `the project ${project}` : `session ${scope?.slice(0, 8)}`;
    return `Not updated: ${key}${id ? `, ${id} in ${where}` : ''}: ${reason}`;
  }),
  ...icons.map(({ key, reason }) => `Icon not used: ${key}: ${reason}. The icon from before stays.`),
];

// An `add` from an addon.json, then a refresh of the add-on's other places, with its `notes`. The add stands also when the
// refresh fails. Its caller already knows about the icon.
function addAndRefresh(addons, scope, fields, noRun) {
  const result = addons.add(scope, fields);
  const { key, cwd } = fields;
  if (!result || !key || !cwd) return result;
  let notes;
  try {
    notes = refreshNotes({ ...addons.refresh({ key, dir: cwd, noRun }), icons: [] });
  } catch (e) {
    notes = [`Not updated: ${key}: ${e.message}`];
  }
  return { ...result, ...(notes.length && { notes }) };
}

module.exports = { createAddonStore, refreshNotes, addAndRefresh, maskLiterals, matchEntry, fillAgent, MAX_ADDONS, MAX_SESSIONS, PLACES };
