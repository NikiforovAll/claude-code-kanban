// The base URL of an HTML preview: a route that serves the HTML file's folder. The folder
// travels in the URL, signed with a key made per board run, so a page cannot name another
// folder and no table of open previews is kept.

const path = require('node:path');
const crypto = require('node:crypto');

const ASSET_ROUTE = '/api/preview/asset';

function createPreviewAssets(key = crypto.randomBytes(32)) {
  const mac = (dir) => crypto.createHmac('sha256', key).update(dir).digest('base64url');

  function baseFor(absHtmlPath) {
    const dir = Buffer.from(path.dirname(absHtmlPath)).toString('base64url');
    return `${ASSET_ROUTE}/${dir}.${mac(dir)}/`;
  }

  function dirOf(token) {
    const [dir, sig, ...rest] = token.split('.');
    if (!dir || !sig || rest.length) return null;
    const want = Buffer.from(mac(dir));
    const got = Buffer.from(sig);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    return Buffer.from(dir, 'base64url').toString();
  }

  function mount(app) {
    app.get(`${ASSET_ROUTE}/:token/*`, (req, res) => {
      const dir = dirOf(req.params.token);
      if (!dir) return res.status(403).json({ error: 'Bad asset token' });
      // The URL is on the board's origin. Opened as a document (a link the page shows, a
      // popup), an HTML or SVG file from this folder would run with the board's API in reach.
      res.setHeader('Content-Security-Policy', 'sandbox');
      res.sendFile(req.params[0], { root: dir, dotfiles: 'deny' }, (err) => {
        if (err && !res.headersSent) res.status(err.status || 404).end();
      });
    });
  }

  return { baseFor, mount };
}

module.exports = { createPreviewAssets };
