// Every add-on in the config dir's addons.json, grouped for `addon list --all`. No result holds a param
// value, so the `agent` text keeps its {param}s: a value one session set, such as a folder, is wrong in another.

const { neededParams } = require('./addons');
const { groupBy } = require('./session-map');

// Single quotes keep braces, `$` and the backslashes of a Windows path as they are in Git Bash.
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

function addCommand(addon, { needs, sessionArg, isManifestOf }) {
  const { url, title, icon, run, cwd } = addon;
  const flag = (name, value) => (value ? [`--${name} ${quote(value)}`] : []);
  const source =
    cwd && isManifestOf(cwd, addon)
      ? flag('manifest', cwd)
      : [quote(url), ...flag('title', title), ...flag('icon', icon), ...flag('run', run), ...flag('cwd', cwd)];
  return ['claude-code-kanban addon add', ...source, ...needs.map((k) => `--param ${quote(`${k}=<value>`)}`), ...flag('session', sessionArg)].join(' ');
}

/**
 * One item per add-on: entries with the same URL template, `run` and `cwd` are one.
 * @param {{addon: object, scope: string}[]} entries the store's `entries()`
 * @param {object} o
 * @param {string|null} o.sessionId the session that `here` and `add` are for
 * @param {string} [o.sessionArg] the session the command must name
 * @param {(dir: string, addon: object) => boolean} o.isManifestOf true when `dir` has the add-on's addon.json
 * @returns {{title: string, places: string[], global: boolean, sessions: string[], needs: string[], here: string|null, add: string|null, agent?: string}[]}
 *   `here` is the id of the entry the session already has, and then `add` is null
 */
function addonCatalog(entries, { sessionId, sessionArg, isManifestOf }) {
  const groups = groupBy(entries, ({ addon: { url, run, cwd } }) => JSON.stringify([url, run, cwd]));
  return [...groups.values()].map((group) => {
    const { addon } = group[0];
    const needs = neededParams(addon.url);
    const agent = group.find((e) => e.addon.agent)?.addon.agent;
    const here = group.find((e) => e.scope === 'global' || e.scope === sessionId)?.addon.id ?? null;
    return {
      title: addon.title,
      places: [...new Set(group.map((e) => e.addon.place))],
      global: group.some((e) => e.scope === 'global'),
      sessions: group.filter((e) => e.scope !== 'global').map((e) => e.scope),
      needs,
      here,
      add: here ? null : addCommand(addon, { needs, sessionArg, isManifestOf }),
      ...(agent && { agent }),
    };
  });
}

module.exports = { addonCatalog };
