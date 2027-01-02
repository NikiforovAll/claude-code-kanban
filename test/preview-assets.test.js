const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { writeFileSync, mkdirSync, mkdtempSync, rmSync } = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const express = require('express');

const { createPreviewAssets } = require('../lib/preview-assets');
const { listen } = require('./helpers/free-port');

describe('preview assets', () => {
  let root;
  let server;
  let origin;
  let assets;
  let base;

  before(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'preview-assets-'));
    mkdirSync(path.join(root, 'page', 'crops'), { recursive: true });
    writeFileSync(path.join(root, 'page', 'index.html'), '<p>page</p>');
    writeFileSync(path.join(root, 'page', 'crops', 'a b.png'), 'PNG');
    writeFileSync(path.join(root, 'page', '.env'), 'SECRET');
    writeFileSync(path.join(root, 'outside.txt'), 'outside');
    assets = createPreviewAssets();
    base = assets.baseFor(path.join(root, 'page', 'index.html'));
    const app = express();
    assets.mount(app);
    server = http.createServer(app);
    origin = `http://127.0.0.1:${await listen(server)}`;
  });
  after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('serves a file under the HTML file folder', async () => {
    const res = await fetch(new URL('crops/a%20b.png', origin + base));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(await res.text(), 'PNG');
  });

  it('sandboxes a file opened as a document and allows no cross-origin read', async () => {
    const res = await fetch(new URL('index.html', origin + base));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-security-policy'), 'sandbox');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('refuses a path that leaves the folder', async () => {
    const res = await fetch(`${origin}${base}..%2Foutside.txt`);
    assert.notEqual(res.status, 200);
    assert.notEqual(await res.text(), 'outside');
  });

  it('refuses a dotfile', async () => {
    const res = await fetch(new URL('.env', origin + base));
    assert.notEqual(res.status, 200);
  });

  it('refuses a folder the board did not sign', async () => {
    const [dir, sig] = base.split('/')[4].split('.');
    const other = Buffer.from(root).toString('base64url');
    const res = await fetch(`${origin}/api/preview/asset/${other}.${sig}/outside.txt`);
    assert.equal(res.status, 403);
    assert.equal((await fetch(`${origin}/api/preview/asset/${dir}/index.html`)).status, 403);
    const foreign = createPreviewAssets().baseFor(path.join(root, 'page', 'index.html'));
    assert.equal((await fetch(new URL('index.html', origin + foreign))).status, 403);
  });
});
