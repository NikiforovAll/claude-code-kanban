const { httpError } = require('./http-error');

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// `file` is a fresh stampedJsonFile of config.json, which the user edits by hand: a write keeps
// every other section, and `save` refuses when `load` could not read the file.
function saveConfigFlag(file, section, field, value) {
  if (typeof value !== 'boolean') throw httpError(400, `${field} must be true or false`);
  const cfg = file.load() ?? {};
  if (!isObject(cfg)) throw httpError(503, 'config.json is not a JSON object; fix or delete it');
  file.save({ ...cfg, [section]: { ...(isObject(cfg[section]) && cfg[section]), [field]: value } });
  return { [field]: value };
}

module.exports = { saveConfigFlag };
