'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_PATHS = 20;
const MAX_BASES = 2;

const exists = (p) =>
  fs.stat(p).then(
    () => true,
    () => false,
  );

/**
 * Finds which relative paths name a real file or folder.
 * @param {unknown} paths
 * @param {unknown} bases absolute folders, tried in order
 * @returns {Promise<Record<string, string>>} the absolute path for each one found
 */
async function existingPaths(paths, bases) {
  const strings = (v, max) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s).slice(0, max) : []);
  const dirs = [...new Set(strings(bases, MAX_BASES).filter((b) => path.isAbsolute(b)))];
  const found = await Promise.all(
    strings(paths, MAX_PATHS).map(async (p) => {
      for (const dir of dirs) {
        const abs = path.resolve(dir, p);
        if (await exists(abs)) return [p, abs];
      }
      return null;
    }),
  );
  return Object.fromEntries(found.filter(Boolean));
}

module.exports = { existingPaths };
