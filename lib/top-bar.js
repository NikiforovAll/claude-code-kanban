const { httpError } = require('./http-error');

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function topBarHidden(cfg) {
  return cfg?.topBar?.hidden === true;
}

// `file` is a fresh stampedJsonFile of config.json, which the user edits by hand: a write keeps
// every other section, and `save` refuses when `load` could not read the file.
function saveTopBar(file, hidden) {
  if (typeof hidden !== 'boolean') throw httpError(400, 'hidden must be true or false');
  const cfg = file.load() ?? {};
  if (!isObject(cfg)) throw httpError(503, 'config.json is not a JSON object; fix or delete it');
  file.save({ ...cfg, topBar: { ...(isObject(cfg.topBar) && cfg.topBar), hidden } });
  return { hidden };
}

module.exports = { topBarHidden, saveTopBar };
