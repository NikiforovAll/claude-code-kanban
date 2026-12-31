// Every add-on in the config dir's addons.json, grouped for `addon list --all`. No result holds the value of
// a setting or a literal value of the address, so the `agent` text keeps its placeholders: a value one session set, such as a folder, is wrong in another.

const { maskLiterals, matchEntry } = require('./addons');
const { SCOPES } = require('./settings-schema');
const { groupBy } = require('./session-map');
const { normalizeProjectPath } = require('../public/project-match');

// Single quotes keep braces, `$` and the backslashes of a Windows path as they are in Git Bash.
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

// The address without its literal values, which can be secret: the user info, and each value after
// the first `?` or `#`. The host and the path stay, because the command is no use without them.
function maskUrl(url) {
  const [, scheme, user = '', page, rest] = url.match(/^([a-z][a-z\d+.-]*:\/\/)?([^/?#]*@)?([^?#]*)(.*)$/is);
  const values = rest.replace(/([?#&;])([^?#&;=]*=)?([^?#&;]*)/g, (_, mark, key = '', value) => mark + key + maskLiterals(value));
  return `${scheme ?? ''}${user && `${maskLiterals(user.slice(0, -1))}@`}${page}${values}`;
}

function addCommand(addon, { needs, sessionArg, fromManifest }) {
  const { url, title, icon, run, cwd } = addon;
  const flag = (name, value) => (value ? [`--${name} ${quote(value)}`] : []);
  const source =
    fromManifest
      ? flag('manifest', cwd)
      : [quote(maskUrl(url)), ...flag('title', title), ...flag('icon', icon), ...flag('run', run), ...flag('cwd', run && cwd)];
  return ['claude-code-kanban addon add', ...source, ...needs.map((k) => `--set ${quote(`${k}=<value>`)}`), ...flag('session', sessionArg)].join(' ');
}

const isSessionEntry = (e) => e.scope !== 'global' && !e.project;
const projectsIn = (group) => group.flatMap((e) => e.project ?? []);
const samePath = (project) => (dir) => !!project && !!dir && normalizeProjectPath(dir) === normalizeProjectPath(project);

/**
 * One item per add-on: entries with the same URL template, `run` and `cwd` are one.
 * @param {{addon: object, scope: string, project?: string}[]} entries the store's `entries()`
 * @param {object} o
 * @param {string|null} o.sessionId the session that `here` and `add` are for
 * @param {string|null} [o.project] the folder of that session's project
 * @param {string} [o.sessionArg] the session the command must name
 * @param {(scope: string, addon: object) => {key: string}[]} [o.missingAt] the store's
 * @param {(dir: string, addon: object) => boolean} o.isManifestOf true when `dir` has the add-on's addon.json
 * @returns {{title: string, places: string[], global: boolean, projects: string[], sessions: string[], needs: string[], here: string|null, add: string|null, replaces?: string, agent?: string}[]}
 *   `here` is the id of the entry the session already has, and then `add` is null;
 *   `replaces` is the id of the session's entry that `add` would overwrite
 */
function addonCatalog(entries, { sessionId, project = null, sessionArg, missingAt = () => [], isManifestOf }) {
  const isProject = samePath(project);
  const groups = groupBy(entries, ({ addon: { url, run, cwd } }) => JSON.stringify([url, run, cwd]));
  const own = entries.filter((e) => e.scope === sessionId).map((e) => e.addon);
  return [...groups.values()].map((group) => {
    const { addon } = group[0];
    const needs = missingAt(sessionId, addon).map((s) => s.key);
    const agent = group.find((e) => e.addon.agent)?.addon.agent;
    const here = group.find((e) => e.scope === 'global' || isProject(e.project) || e.scope === sessionId)?.addon.id ?? null;
    const fromManifest = !here && !!addon.cwd && isManifestOf(addon.cwd, addon);
    const replaces = here ? null : matchEntry(own, { url: addon.url, key: fromManifest && addon.key })?.id;
    return {
      title: addon.title,
      places: [...new Set(group.map((e) => e.addon.place))],
      global: group.some((e) => e.scope === 'global'),
      projects: projectsIn(group),
      sessions: group.filter(isSessionEntry).map((e) => e.scope),
      needs,
      here,
      add: here ? null : addCommand(addon, { needs, sessionArg, fromManifest }),
      ...(replaces && { replaces }),
      ...(agent && { agent }),
    };
  });
}

/**
 * The add-ons of the config dir for the hub's add-on picker, one row per add-on. No row holds the value of a setting or a command.
 * @param {{addon: object, scope: string, project?: string}[]} entries the store's `entries()`
 * @param {{sessionId: string|null, project?: string|null, projectOf?: (sid: string) => string|null|undefined, taglineOf?: (addon: object) => string|null}} o the session that `here` is for, the folder of its project, the project of any session, and the line that describes an add-on
 * @param {(scope: string|object, addon: object) => {key: string}[]} [missingAt] the store's
 * @returns {{id: string, key: string|null, url: string, title: string, icon: string|null, iconSvg?: string, tagline?: string, place: string, needs: object[], global: string|null, project: string|null, here: string|null, projects: string[], sessions: number, projectSessions: number}[]}
 *   `global`, `project` and `here` are the ids of the entry for every session, of the session's project and of the session's own;
 *   `needs` has each required setting that a new entry must be given, with the scopes where it has no value in `missing`;
 *   `projects` has the folder of each project that has the add-on, and `projectSessions` counts the sessions of this project with an entry of their own
 */
function pickerRows(entries, { sessionId, project = null, projectOf = () => null, taglineOf = () => null }, missingAt = () => []) {
  // As matchEntry does, so a move takes off the entries that a row counts: an entry with no key belongs to the key with its URL.
  const keys = new Map(entries.filter((e) => e.addon.key).map((e) => [e.addon.url, e.addon.key]));
  const keyOf = ({ addon }) => addon.key ?? keys.get(addon.url) ?? null;
  const isProject = samePath(project);
  const scopes = { session: sessionId, project: project && { project }, global: 'global' };
  const needsOf = (addon) => {
    const missing = SCOPES.map((kind) => [kind, scopes[kind] ? missingAt(scopes[kind], addon).map((s) => s.key) : []]);
    return (addon.settings ?? [])
      .map((s) => ({ ...s, missing: missing.filter(([, keys]) => keys.includes(s.key)).map(([kind]) => kind) }))
      .filter((s) => s.missing.length);
  };
  const groups = groupBy(entries, (e) => JSON.stringify([keyOf(e), keyOf(e) ? null : e.addon.url]));
  return [...groups.values()].map((group) => {
    const idOf = (test) => group.find(test)?.addon.id ?? null;
    const global = idOf((e) => e.scope === 'global');
    const ofProject = idOf((e) => isProject(e.project));
    const here = idOf((e) => e.scope === sessionId);
    const { addon } = group.find((e) => e.addon.id === (here ?? ofProject ?? global)) ?? group[0];
    const sessions = group.filter(isSessionEntry);
    const tagline = taglineOf(addon);
    return {
      id: addon.id,
      key: keyOf(group[0]),
      url: addon.url,
      title: addon.title,
      icon: addon.icon ?? null,
      ...(addon.iconSvg && { iconSvg: addon.iconSvg }),
      ...(tagline && { tagline }),
      place: addon.place,
      needs: needsOf(addon),
      global,
      project: ofProject,
      here,
      projects: projectsIn(group),
      sessions: sessions.length,
      projectSessions: project ? sessions.filter((e) => isProject(projectOf(e.scope))).length : 0,
    };
  });
}

module.exports = { addonCatalog, pickerRows };
