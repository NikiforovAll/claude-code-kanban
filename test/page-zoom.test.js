const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createPageZoomStore, MAX_SITES } = require('../lib/page-zoom');
const { stampedJsonFile } = require('../lib/stamped-json-file');
const { writeJsonAtomic } = require('../lib/write-json-atomic');
const { scratchConfigDir, startServer } = require('./helpers/server');

const A = 'https://a.example';
const B = 'http://localhost:4100';
const DAY = 24 * 60 * 60 * 1000;

function setup(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-page-zoom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'page-zoom.json');
  if (text !== undefined) fs.writeFileSync(file, text);
  let day = 0;
  const open = (opts) =>
    createPageZoomStore(stampedJsonFile(file, writeJsonAtomic), { now: () => new Date(Date.UTC(2026, 0, 1) + DAY * day++), ...opts });
  return { file, open, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

describe('page zoom store', () => {
  it('keeps a value for each site, and a new board reads it without the dates', (t) => {
    const s = setup(t);
    const store = s.open();
    assert.deepEqual(store.all(), {});
    store.set(A, 1.3);
    store.set(B, 0.8);
    assert.deepEqual(s.read(), {
      [A]: { zoom: 1.3, at: '2026-01-01T00:00:00.000Z' },
      [B]: { zoom: 0.8, at: '2026-01-02T00:00:00.000Z' },
    });
    assert.deepEqual(s.open().all(), { [A]: 1.3, [B]: 0.8 });
  });

  it('removes a site at 100%', (t) => {
    const s = setup(t);
    const store = s.open();
    store.set(A, 1.3);
    store.set(B, 1.2);
    store.set(A, 1);
    assert.deepEqual(Object.keys(s.read()), [B]);
    store.set(B, 1.0000000000000002);
    assert.deepEqual(s.read(), {});
  });

  it('writes nothing when a site with no value is reset', (t) => {
    const s = setup(t);
    s.open().set(A, 1);
    assert.equal(fs.existsSync(s.file), false);
  });

  it('keeps what another board on the same file wrote', (t) => {
    const s = setup(t);
    const [one, two] = [s.open(), s.open()];
    one.set(A, 1.3);
    two.set(B, 1.1);
    assert.deepEqual(one.all(), { [A]: 1.3, [B]: 1.1 });
  });

  it('drops the site changed longest ago at the limit', (t) => {
    const s = setup(t);
    const store = s.open({ max: 2 });
    store.set(A, 1.3);
    store.set(B, 1.1);
    store.set(A, 1.4);
    store.set('https://c.example', 1.2);
    assert.deepEqual(store.all(), { [A]: 1.4, 'https://c.example': 1.2 });
  });

  it('goes by the dates in the file, not by its order, and holds 2,000 sites', (t) => {
    const at = (n) => new Date(Date.UTC(2020, 0, 1) + n * DAY).toISOString();
    const sites = Array.from({ length: MAX_SITES }, (_, n) => [`https://s${n}.example`, { zoom: 1.1, at: at(MAX_SITES - n) }]);
    const s = setup(t, JSON.stringify(Object.fromEntries(sites)));
    const store = s.open({ now: () => new Date(Date.UTC(2030, 0, 1)) });
    store.set(A, 1.3);
    const kept = store.all();
    assert.equal(MAX_SITES, 2000);
    assert.equal(Object.keys(kept).length, MAX_SITES);
    assert.equal(kept[A], 1.3);
    assert.equal(`https://s${MAX_SITES - 1}.example` in kept, false);
    assert.equal(kept['https://s0.example'], 1.1);
  });

  it('refuses a bad origin or zoom and writes nothing', (t) => {
    const s = setup(t);
    const store = s.open();
    const long = `https://${'a.'.repeat(200)}example`;
    for (const bad of [undefined, null, 1, '', 'a.example', 'null', '__proto__', 'file:///a', 'ftp://a.example', 'javascript:1', `${A}/`, `${A}/page?q=1`, 'https://A.example', 'https://a.example:443', 'https://user@a.example', long]) {
      assert.throws(() => store.set(bad, 1.3), { status: 400 }, String(bad));
      assert.throws(() => store.set(bad, 1), { status: 400 }, String(bad));
    }
    for (const bad of [undefined, null, '1.3', Number.NaN, Number.POSITIVE_INFINITY, 0, 0.69, 2.01]) assert.throws(() => store.set(A, bad), { status: 400 }, String(bad));
    assert.equal(fs.existsSync(s.file), false);
  });

  it('reads a broken file as no zoom, and does not replace it', (t) => {
    const s = setup(t, '{"https://a.example": {"zoo');
    const store = s.open();
    assert.deepEqual(store.all(), {});
    assert.throws(() => store.set(A, 1.3), { status: 503, expose: true });
    assert.deepEqual(store.all(), {});
    assert.equal(fs.readFileSync(s.file, 'utf8'), '{"https://a.example": {"zoo');
  });

  it('skips the entries it cannot use', (t) => {
    const s = setup(t, JSON.stringify({ [A]: { zoom: 1.3 }, [B]: { zoom: 9, at: 'x' }, 'https://c.example': null, page: { zoom: 1.2 } }));
    assert.deepEqual(s.open().all(), { [A]: 1.3 });
    for (const text of ['[1]', '"x"', '3', 'null']) assert.deepEqual(setup(t, text).open().all(), {}, text);
  });

  it('keeps the old value when the save fails', (t) => {
    const s = setup(t);
    const file = stampedJsonFile(s.file, writeJsonAtomic);
    const store = createPageZoomStore({
      load: file.load,
      save: () => {
        throw new Error('disk full');
      },
    });
    assert.throws(() => store.set(A, 1.3), /disk full/);
    assert.deepEqual(store.all(), {});
  });
});

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const line = (start) => new RegExp(`^${start}.*$`, 'm').exec(src)[0];

function board(respond = () => ({ ok: true })) {
  const page = { sent: [], toasts: [], timers: new Map(), views: [] };
  let timer = 0;
  const ctx = vm.createContext({
    URL,
    api: async (url, { body }) => {
      page.sent.push({ url, ...body });
      return respond();
    },
    showToast: (msg, type) => page.toasts.push(type ? `${type}: ${msg}` : msg),
    setTimeout: (run) => {
      page.timers.set(++timer, run);
      return timer;
    },
    clearTimeout: (id) => page.timers.delete(id),
    urlPaneFrames: () => page.views.map((v) => v.frame),
  });
  vm.runInContext(
    `${['const ZOOM_MIN', 'const ZOOM_MAX', 'let pageZooms', 'const pageZoomTimers', 'const PAGE_ZOOM_SAVE_MS', 'const siteOfFrame'].map(line).join('\n')}
    ${['clampZoom', 'nextZoom', 'zoomLabel', 'applyPageZoom', 'adjustPageZoom', 'savePageZoom'].map(fn).join('\n')}`,
    ctx,
  );
  page.open = (url) => {
    const label = { textContent: '' };
    const style = new Map();
    const view = { label, zoom: () => style.get('--url-zoom') };
    view.frame = { src: url, style: { setProperty: (k, v) => style.set(k, v) }, parentElement: { querySelector: () => label } };
    view.querySelector = () => view.frame;
    page.views.push(view);
    ctx.applyPageZoom(view.frame);
    return view;
  };
  page.press = (view, delta) => ctx.adjustPageZoom(new URL(view.frame.src).origin, delta);
  page.save = async () => {
    const due = [...page.timers.values()];
    page.timers.clear();
    await Promise.all(due.map((run) => run()));
  };
  return page;
}

describe('page zoom on the board', () => {
  it('changes only the frames of that site, and a page opened later gets its zoom', () => {
    const b = board();
    const [a1, a2, other] = [`${A}/one`, `${A}/two?q=1`, B].map(b.open);
    b.press(a1, 0.1);
    b.press(a1, 0.1);
    assert.deepEqual([a1, a2, other].map((v) => v.zoom()), ['1.2', '1.2', '1']);
    assert.deepEqual([a1, a2, other].map((v) => v.label.textContent), ['120%', '120%', '100%']);
    assert.equal(b.open(`${A}/three`).zoom(), '1.2');
    b.press(a2, 0);
    assert.equal(a1.label.textContent, '100%');
  });

  it('sends one write a site after the last press', async () => {
    const b = board();
    const [a, other] = [A, B].map(b.open);
    for (let i = 0; i < 3; i++) b.press(a, 0.1);
    b.press(other, -0.1);
    assert.deepEqual(b.sent, []);
    await b.save();
    const url = '/api/config/page-zoom';
    assert.deepEqual(b.sent, [{ url, origin: A, zoom: 1.3 }, { url, origin: B, zoom: 0.9 }]);
  });

  it('stops at the limits', () => {
    const b = board();
    const a = b.open(A);
    for (let i = 0; i < 15; i++) b.press(a, 0.1);
    assert.equal(a.zoom(), '2');
    assert.equal(b.toasts.length, 10);
  });

  it('works with a server that has no route, and shows any other failure', async () => {
    const old = board(() => ({ ok: false, status: 404 }));
    const a = old.open(A);
    old.press(a, 0.1);
    await old.save();
    assert.equal(a.zoom(), '1.1');
    assert.deepEqual(old.toasts, ['Page 110%']);

    const broken = board(() => ({ ok: false, status: 503, json: async () => ({ error: 'page-zoom.json cannot be read' }) }));
    broken.press(broken.open(A), 0.1);
    await broken.save();
    assert.equal(broken.toasts[1], 'error: Page zoom not saved (page-zoom.json cannot be read)');
  });
});

describe('page zoom route', () => {
  it('saves a site, and the config gives it back without the date', async (t) => {
    const base = await startServer(t, scratchConfigDir());
    const post = (body) =>
      fetch(`${base}/api/config/page-zoom`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const saved = async () => (await (await fetch(`${base}/api/config`)).json()).pageZoom;
    assert.deepEqual(await saved(), {});
    assert.deepEqual(await (await post({ origin: A, zoom: 1.3 })).json(), { origin: A, zoom: 1.3 });
    assert.deepEqual(await saved(), { [A]: 1.3 });
    for (const bad of [{}, { origin: 'file:///a', zoom: 1.2 }, { origin: A, zoom: 5 }]) assert.equal((await post(bad)).status, 400);
    await post({ origin: A, zoom: 1 });
    assert.deepEqual(await saved(), {});
  });
});
