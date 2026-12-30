const { parseOrigin } = require('./frame-policy');
const { httpError } = require('./http-error');

const MAX_SITES = 2000;
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 2;
// A host name has at most 253 characters.
const MAX_ORIGIN = 300;

const isOrigin = (value) =>
  typeof value === 'string' && value.length <= MAX_ORIGIN && parseOrigin(value)?.origin === value;
const isZoom = (value) => typeof value === 'number' && value >= MIN_ZOOM && value <= MAX_ZOOM;

/**
 * The zoom of each site that is not at 100%, by origin: `{"<origin>": {zoom, at}}`.
 * @param {{load: () => object|null|undefined, save: (data: object) => void}} file a stampedJsonFile
 */
function createPageZoomStore(file, { max = MAX_SITES, now = () => new Date() } = {}) {
  let sites = new Map();

  function refresh() {
    const data = file.load();
    if (data === undefined) return;
    const valid = Object.entries(data ?? {}).filter(([origin, e]) => isOrigin(origin) && isZoom(e?.zoom));
    sites = new Map(valid.map(([origin, { zoom, at }]) => [origin, { zoom, at: typeof at === 'string' ? at : '' }]));
  }

  function commit(next) {
    file.save(Object.fromEntries(next));
    sites = next;
  }

  // 1 is a reset: the site leaves the file.
  function set(origin, value) {
    if (!isOrigin(origin)) throw httpError(400, 'origin must be an http or https origin');
    if (!isZoom(value)) throw httpError(400, `zoom must be a number from ${MIN_ZOOM} to ${MAX_ZOOM}`);
    const zoom = Math.round(value * 100) / 100;
    refresh();
    const others = [...sites].filter(([o]) => o !== origin);
    if (zoom === 1) {
      if (others.length < sites.size) commit(new Map(others));
    } else {
      others.sort(([, a], [, b]) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
      commit(new Map([...others, [origin, { zoom, at: now().toISOString() }]].slice(-max)));
    }
    return { origin, zoom };
  }

  function all() {
    refresh();
    return Object.fromEntries([...sites].map(([origin, { zoom }]) => [origin, zoom]));
  }

  return { all, set };
}

module.exports = { createPageZoomStore, MAX_SITES };
