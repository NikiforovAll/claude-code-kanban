// The address of an add-on's page. The `url` of an entry is its author's, and its port is a preference: the port that the
// board chose (`port`, lib/addon-ports.js) replaces it. An entry with no `port` uses the one of its `url`.

const { portOf } = require('./panes');

const PLACEHOLDER = /\{([^{}]*)\}/g;
const AUTHORITY = /^(https?:\/\/(?:[^/?#@]*@)?(?:\[[^\]/?#]*\]|[^:/?#]*))(?::\d*)?(?=[/?#]|$)/i;

const sampleUrl = (url) => url.replace(PLACEHOLDER, 'x');

// Replaced in the text, because `new URL()` encodes the braces of a placeholder in the path.
const addressOf = ({ url, port, run }) => (port && run ? url.replace(AUTHORITY, (_, start) => `${start}:${port}`) : url);

function urlPort(url) {
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: portOf(u) };
}

// Null for a URL that does not parse: a hand edit of the file can put one there.
function targetOf(entry) {
  try {
    return urlPort(sampleUrl(addressOf(entry)));
  } catch {
    return null;
  }
}

const isPort = (port) => Number.isInteger(port) && port > 0 && port < 65536;

// Entries that start their server the same way share it.
const sameStart = (a, b) => !!a.run && a.run === b.run && (a.cwd || '') === (b.cwd || '');

module.exports = { PLACEHOLDER, sampleUrl, addressOf, urlPort, targetOf, isPort, sameStart };
