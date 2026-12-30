const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = readFileSync(path.join(__dirname, '..', 'public/sw.js'), 'utf8');
const ORIGIN = 'http://localhost:4100';

function worker() {
  const on = {};
  const cache = new Map();
  const net = { up: true };
  const keyOf = (r) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;
  const response = (body) => ({ ok: true, body, clone: () => response(body) });
  vm.runInNewContext(src, {
    URL,
    Response: { error: () => 'error' },
    self: { addEventListener: (type, run) => { on[type] = run; }, location: { origin: ORIGIN } },
    fetch: async (r) => {
      if (!net.up) throw new Error('offline');
      return response(`body of ${keyOf(r)}`);
    },
    caches: {
      open: async () => ({ put: async (r, res) => cache.set(keyOf(r), res) }),
      match: async (r) => cache.get(keyOf(r)),
    },
  });
  const get = async (url) => {
    let answer;
    on.fetch({ request: { url: new URL(url, ORIGIN).href }, respondWith: (p) => { answer = p; } });
    const res = await answer;
    await new Promise(setImmediate);
    return res;
  };
  return { get, net, cached: () => [...cache.keys()] };
}

describe('service worker', () => {
  it('keeps one copy of the page for all session links, and the newest one', async () => {
    const w = worker();
    for (const url of ['/', '/index.html', '/?session=a', '/?session=b&search=x']) await w.get(url);
    assert.deepEqual(w.cached(), [`${ORIGIN}/`]);
    w.net.up = false;
    assert.equal((await w.get('/?session=never-opened')).body, `body of ${ORIGIN}/?session=b&search=x`);
  });

  it('keeps other files under their own address, and no API answer', async () => {
    const w = worker();
    await w.get('/app.js');
    await w.get('/terminal.html');
    assert.equal(await w.get('/api/sessions'), undefined);
    assert.deepEqual(w.cached(), [`${ORIGIN}/app.js`, `${ORIGIN}/terminal.html`]);
    w.net.up = false;
    assert.equal(await w.get('/style.css'), 'error');
  });
});
