// Reads the addon.json of an add-on's folder, for the CLI and for the store's `refresh`. The store checks the values (lib/addons.js).

const fs = require('node:fs');
const path = require('node:path');
const { isSvgFile, readSvgIcon } = require('./addon-icon');

// Throws what is wrong with the file.
function parseAddonManifest(dir) {
  const file = path.join(dir, 'addon.json');
  let m;
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`Cannot read ${file}: ${e.code || e.message}`);
  }
  if (m?.kind !== 'addon' || typeof m.id !== 'string' || typeof m.url !== 'string') {
    throw new Error(`${file} is not an add-on manifest: it needs "kind": "addon", an id and a url`);
  }
  return m;
}

// The SVG file goes along as text, so no page reads the folder. `iconError` is why the entry gets no icon from the manifest.
function manifestIcon(dir, icon) {
  if (!isSvgFile(icon)) return { icon };
  const { svg, error } = readSvgIcon(dir, icon);
  return error ? { iconError: `${icon} ${error}` } : { iconSvg: svg, iconFile: icon };
}

/** The manifest in `dir` as the fields that the store's `add` takes, with `iconError` for an icon file that is not usable. */
function readAddonManifest(dir) {
  const { id, url, run, title, icon, place, agent, contract, settings } = parseAddonManifest(dir);
  return { key: id, url, run, cwd: dir, title, ...manifestIcon(dir, icon), defaultPlace: place, agent, contract, settings };
}

/** What the addon.json in the add-on's folder says about it in one line, or null. */
function addonTagline({ key, cwd }) {
  if (!key || !cwd) return null;
  try {
    const { id, listing } = parseAddonManifest(cwd);
    return id === key && typeof listing?.tagline === 'string' ? listing.tagline : null;
  } catch {
    return null;
  }
}

module.exports = { addonTagline, parseAddonManifest, readAddonManifest };
