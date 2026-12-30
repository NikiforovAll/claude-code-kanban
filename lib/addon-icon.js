'use strict';

// Reads and checks the SVG icon of an add-on (`icon` in addon.json).
//
// The pages show the text as a CSS mask, never as markup, so a script or a link in it cannot run. The check is
// for a file that the browser cannot draw: a mask of such a file shows nothing, and the first letter is better.
//
// CANONICAL COPY: scripts/security-lib/addon-icon.js in the claude-code-hub repo.
// Run scripts/sync-security-lib.sh after editing.

const fs = require('node:fs');
const path = require('node:path');
const { isContained } = require('./contain');

const MAX_BYTES = 16 * 1024;
const SVG_NS = 'http://www.w3.org/2000/svg';
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const BAD_ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i;

const isSvgFile = (icon) => typeof icon === 'string' && /\.svg$/i.test(icon.trim());

/** What is wrong with the text of an icon, or null. */
function svgError(text) {
  if (typeof text !== 'string') return 'is not text';
  if (Buffer.byteLength(text) > MAX_BYTES) return `is over ${MAX_BYTES / 1024} KB`;
  if (/[\uFFFD\p{Surrogate}]/u.test(text)) return 'is not UTF-8 text';
  const body = text.replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, '').trim();
  if (/<!DOCTYPE/i.test(body)) return 'has a DOCTYPE';
  const xml = body.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (BAD_ENTITY.test(xml)) return 'is not valid XML';
  const open = [];
  const prefixes = new Set(['xml', 'xmlns']);
  const used = new Set();
  let root = null;
  for (let at = 0; at < xml.length; ) {
    TAG.lastIndex = at;
    const tag = TAG.exec(xml);
    if (!tag || (root && !open.length)) return root ? 'is not valid XML' : 'is not an SVG file';
    const [, closes, name, attributes, empty] = tag;
    if (closes) {
      if (open.pop() !== name) return 'is not valid XML';
    } else {
      const values = Object.fromEntries([...attributes.matchAll(ATTRIBUTE)].map((m) => [m[1], m[2] ?? m[3]]));
      for (const key of [name, ...Object.keys(values)]) {
        if (key.startsWith('xmlns:')) prefixes.add(key.slice(6));
        else if (key.includes(':')) used.add(key.split(':')[0]);
      }
      root ??= { name, values };
      if (!empty) open.push(name);
    }
    const next = xml.indexOf('<', TAG.lastIndex);
    at = next < 0 ? xml.length : next;
  }
  if (root?.name !== 'svg' || root.values.xmlns !== SVG_NS) return `is not an SVG file: it needs <svg xmlns="${SVG_NS}">`;
  if (open.length || [...used].some((p) => !prefixes.has(p))) return 'is not valid XML';
  if (!root.values.viewBox) return 'has no viewBox';
  return null;
}

/**
 * The SVG file that an addon.json in `dir` names.
 * @returns {{svg: string} | {error: string}} `error` completes "<file> …"
 */
function readSvgIcon(dir, icon) {
  const file = path.resolve(dir, icon.trim());
  if (!isContained(file, dir)) return { error: "is outside the add-on's folder" };
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { error: 'is not a file' };
    if (stat.size > MAX_BYTES) return { error: `is over ${MAX_BYTES / 1024} KB` };
    const svg = fs.readFileSync(file, 'utf8');
    const error = svgError(svg);
    return error ? { error } : { svg };
  } catch (e) {
    return { error: e.code === 'ENOENT' ? 'is missing' : `cannot be read: ${e.code ?? e.message}` };
  }
}

module.exports = { isSvgFile, readSvgIcon, svgError };
