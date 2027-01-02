const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { createShowStore, mountShowRoutes, showBodyParser, SHOW_PATH } = require('../lib/show');
const { listen } = require('./helpers/free-port');

const TOKEN = 't'.repeat(64);
const TERMINAL = 'dddddddd-0000-0000-0000-000000000001';
const OTHER_TERMINAL = 'dddddddd-0000-0000-0000-000000000002';
const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'aaaaaaaa-0000-0000-0000-000000000002';
const UNKNOWN = 'aaaaaaaa-0000-0000-0000-000000000009';

function board(root, saved = {}) {
  const events = [];
  const state = { saves: 0, map: saved, removed: [], asked: [] };
  const store = createShowStore({
    load: () => state.map,
    onChange: () => { state.saves++; state.map = store.prune(() => true); },
    resolveDir: (id) => ([A, B].includes(id) ? path.join(root, id, 'scratchpad', '.cck', 'show') : null),
    onPosted: (e) => events.push({ type: 'show:posted', ...e }),
  });
  const app = express();
  app.use(SHOW_PATH, showBodyParser());
  app.use(express.json({ limit: '1mb' }));
  mountShowRoutes(app, {
    store,
    authorized: (t) => t === TOKEN,
    hasTerminal: (id) => id === TERMINAL,
    readPreviewFile: async (abs) => {
      if (!fs.existsSync(abs)) throw Object.assign(new Error('File not found'), { status: 404 });
      if (abs.endsWith('.png')) return { content: null, kind: 'image' };
      if (abs.endsWith('.bin')) return { content: null, kind: null };
      return { content: fs.readFileSync(abs, 'utf8'), kind: abs.endsWith('.md') ? 'markdown' : 'text' };
    },
    broadcast: (e) => events.push(e),
    onRemoved: (sessionId, paths) => state.removed.push({ sessionId, paths }),
    hasDockItem: (_owner, id) => id === 'a1',
    askPages: async (event) => { state.asked.push(event); return { status: 'shown' }; },
  });
  return { app, store, events, state };
}

async function serve(app) {
  const server = http.createServer(app);
  const base = `http://127.0.0.1:${await listen(server)}`;
  const call = async (method, url, body, token = TOKEN) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers['x-terminal-token'] = token;
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { server, call };
}

const showUrl = (terminalId = TERMINAL) => `/api/terminals/${terminalId}/show`;

async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return check();
}

// Writes a claim's file and waits for its refresh, so no late event lands in a later check.
async function write(b, post, text) {
  const since = b.events.length;
  fs.writeFileSync(post.path, text);
  assert.ok(await until(() => b.events.slice(since).some((e) => e.type === 'show:posted' && e.id === post.id)));
}

describe('show routes', () => {
  let root;
  let b;
  let api;

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-show-'));
    b = board(root);
    api = await serve(b.app);
  });

  after(() => {
    api.server.close();
    b.store.prune(() => false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const showDir = (id) => path.join(root, id, 'scratchpad', '.cck', 'show');

  it('answers an empty card before the first post', async () => {
    const r = await api.call('GET', showUrl());
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { sessionId: null, posts: [] });
  });

  it('claims a markdown card in the scratchpad and sends show:posted without the content', async () => {
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan' });
    assert.equal(r.status, 200);
    const file = path.join(showDir(A), `${r.body.id}.md`);
    assert.deepEqual({ ...r.body, id: undefined }, { id: undefined, title: 'Plan', key: null, index: 1, count: 1, replaced: false, path: file });
    const index = JSON.parse(fs.readFileSync(path.join(showDir(A), 'index.json'), 'utf8'));
    assert.equal(index.sessionId, A);
    assert.deepEqual(index.posts.map((p) => [p.id, p.kind, p.file]), [[r.body.id, 'markdown', null]]);
    const { path: _, ...shown } = r.body;
    assert.deepEqual(b.events.at(-1), { type: 'show:posted', terminalId: TERMINAL, sessionId: A, ...shown });

    await write(b, r.body, '# Plan');
    const got = await api.call('GET', `${showUrl()}/${r.body.id}`);
    assert.deepEqual(got.body, { id: r.body.id, title: 'Plan', key: null, kind: 'markdown', content: '# Plan', file: null, path: file, url: null });
  });

  it('replaces a keyed post in place, keeping its id and position', async () => {
    const first = await api.call('POST', showUrl(), { sessionId: A, title: 'Diagram', key: 'arch' });
    await write(b, first.body, 'v1');
    await write(b, (await api.call('POST', showUrl(), { sessionId: A, title: 'Notes' })).body, 'n');
    const again = await api.call('POST', showUrl(), { sessionId: A, title: 'Diagram v2', key: 'arch', kind: 'html' });
    const html = path.join(showDir(A), `${first.body.id}.html`);
    assert.deepEqual(again.body, { id: first.body.id, title: 'Diagram v2', key: 'arch', index: 2, count: 3, replaced: true, path: html });
    assert.equal(fs.existsSync(path.join(showDir(A), `${first.body.id}.md`)), false);
    await write(b, again.body, '<p>v2</p>');
    const list = await api.call('GET', showUrl());
    assert.deepEqual(list.body.posts.map((p) => p.title), ['Plan', 'Diagram v2', 'Notes']);
    const got = await api.call('GET', `${showUrl()}/${first.body.id}`);
    assert.equal(got.body.kind, 'html');
    assert.equal(got.body.content, '<p>v2</p>');
  });

  it('posts a file by path and reads it on each GET', async () => {
    const md = path.join(root, 'doc.md');
    fs.writeFileSync(md, 'one');
    const png = path.join(root, 'shot.png');
    fs.writeFileSync(png, 'x');
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 'Doc', file: md });
    assert.equal(r.status, 200);
    assert.equal(r.body.path, null);
    fs.writeFileSync(md, 'two');
    const got = await api.call('GET', `${showUrl()}/${r.body.id}`);
    assert.deepEqual(got.body, { id: r.body.id, title: 'Doc', key: null, kind: 'markdown', content: 'two', file: md, path: md, url: null });

    const img = await api.call('POST', showUrl(), { sessionId: A, title: 'Shot', file: png });
    const gotImg = await api.call('GET', `${showUrl()}/${img.body.id}`);
    assert.equal(gotImg.body.kind, 'image');
    assert.equal(gotImg.body.content, null);
    assert.equal(gotImg.body.url, `/api/preview/image?path=${encodeURIComponent(png)}`);

    fs.rmSync(md);
    assert.equal((await api.call('GET', `${showUrl()}/${r.body.id}`)).status, 404);
  });

  it('draws an SVG file as HTML without its prolog', async () => {
    const svg = path.join(root, 'pic.svg');
    fs.writeFileSync(svg, '<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg viewBox="0 0 2 1"/>');
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 'Pic', file: svg });
    const got = await api.call('GET', `${showUrl()}/${r.body.id}`);
    assert.equal(got.body.kind, 'html');
    assert.equal(got.body.content, '\n<svg viewBox="0 0 2 1"/>');
  });

  it('refuses a file that is missing or cannot be shown', async () => {
    const missing = await api.call('POST', showUrl(), { sessionId: A, title: 'x', file: path.join(root, 'nope.md') });
    assert.equal(missing.status, 400);
    assert.match(missing.body.error, /file not found/);
    fs.writeFileSync(path.join(root, 'blob.bin'), 'x');
    assert.equal((await api.call('POST', showUrl(), { sessionId: A, title: 'x', file: path.join(root, 'blob.bin') })).status, 400);
  });

  it('answers 401 without the token, 404 for no live terminal, 409 for no transcript', async () => {
    const body = { sessionId: A, title: 't' };
    const before = b.events.length;
    assert.equal((await api.call('POST', showUrl(), body, null)).status, 401);
    assert.equal((await api.call('POST', showUrl(), body, 'wrong')).status, 401);
    assert.equal((await api.call('DELETE', showUrl(), undefined, 'wrong')).status, 401);
    const gone = await api.call('POST', showUrl(OTHER_TERMINAL), body);
    assert.equal(gone.status, 404);
    assert.equal((await api.call('DELETE', showUrl(OTHER_TERMINAL))).status, 404);
    const unknown = await api.call('POST', showUrl(), { ...body, sessionId: UNKNOWN });
    assert.equal(unknown.status, 409);
    assert.ok(unknown.body.error);
    assert.equal(b.events.length, before);
    assert.equal((await api.call('GET', `${showUrl()}/${'0'.repeat(8)}-0000-0000-0000-000000000000`)).status, 404);
    assert.equal((await api.call('GET', `${showUrl()}/..%2Findex`)).status, 404);
  });

  it('answers 400 for a bad body', async () => {
    const bad = [
      { title: 't' },
      { sessionId: 'nope', title: 't' },
      { sessionId: A },
      { sessionId: A, title: 't', kind: 'svg' },
      { sessionId: A, title: 't', key: 7 },
      { sessionId: A, title: 't', file: 'relative.md' },
      { sessionId: A, title: 't', base: 'relative/repo' },
      { sessionId: A, title: 't', base: path.join(root, 'no-such-repo') },
    ];
    for (const body of bad) {
      const r = await api.call('POST', showUrl(), body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(typeof r.body.error, 'string');
    }
  });

  it('keeps the base of a post in the list, so its links resolve against it', async () => {
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 'Stack', key: 'stack', base: root });
    assert.equal(r.status, 200);
    const list = await api.call('GET', showUrl());
    assert.equal(list.body.posts.find((p) => p.id === r.body.id).base, root);
    await api.call('POST', showUrl(), { sessionId: A, title: 'Stack', key: 'stack' });
    const again = await api.call('GET', showUrl());
    assert.equal(again.body.posts.find((p) => p.id === r.body.id).base, null);
  });

  it('refuses inline content and names the claim form', async () => {
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 't', content: 'c' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /call show with only title and key to get a file/);
  });

  it('switches the card to a new session id and saves the map', async () => {
    const saves = b.state.saves;
    const r = await api.call('POST', showUrl(), { sessionId: B, title: 'After clear' });
    await write(b, r.body, 'b');
    assert.deepEqual({ index: r.body.index, count: r.body.count }, { index: 1, count: 1 });
    assert.equal(b.state.saves, saves + 1);
    assert.deepEqual(b.state.map, { [TERMINAL]: B });
    const list = await api.call('GET', showUrl());
    assert.equal(list.body.sessionId, B);
    assert.deepEqual(list.body.posts.map((p) => p.title), ['After clear']);
    assert.ok(fs.existsSync(path.join(showDir(A), 'index.json')));
    await write(b, (await api.call('POST', showUrl(), { sessionId: B, title: 'Second' })).body, 'b2');
    assert.equal(b.state.saves, saves + 1);
  });

  it('reads the posts back after a restart', async () => {
    const before = await api.call('GET', showUrl());
    const again = board(root, b.state.map);
    const api2 = await serve(again.app);
    try {
      const after = await api2.call('GET', showUrl());
      assert.deepEqual(after.body, before.body);
      const id = after.body.posts[0].id;
      assert.equal((await api2.call('GET', `${showUrl()}/${id}`)).body.content, 'b');
    } finally {
      api2.server.close();
    }
  });

  it('DELETE of one post drops it and its file and sends show:removed', async () => {
    const posts = (await api.call('GET', showUrl())).body.posts;
    const id = posts.find((p) => p.title === 'Second').id;
    const url = `${showUrl()}/${id}`;
    assert.equal((await api.call('DELETE', url, undefined, 'wrong')).status, 401);
    assert.equal((await api.call('DELETE', `${showUrl(OTHER_TERMINAL)}/${id}`)).status, 404);
    assert.equal((await api.call('DELETE', url)).status, 204);
    assert.deepEqual(b.events.at(-1), { type: 'show:removed', terminalId: TERMINAL, sessionId: B, id, count: posts.length - 1 });
    assert.deepEqual(b.state.removed.at(-1), { sessionId: B, paths: [path.join(showDir(B), `${id}.md`)] });
    assert.equal(fs.existsSync(path.join(showDir(B), `${id}.md`)), false);
    assert.deepEqual((await api.call('GET', showUrl())).body.posts.map((p) => p.title), ['After clear']);
    assert.equal((await api.call('GET', url)).status, 404);
    assert.equal((await api.call('DELETE', url)).status, 404);
  });

  it('DELETE of one file post keeps the session\'s file', async () => {
    const file = path.join(root, 'keep.md');
    fs.writeFileSync(file, '# keep');
    const r = await api.call('POST', showUrl(), { sessionId: B, title: 'File', file });
    assert.equal((await api.call('DELETE', `${showUrl()}/${r.body.id}`)).status, 204);
    assert.deepEqual(b.state.removed.at(-1), { sessionId: B, paths: [file] });
    assert.ok(fs.existsSync(file));
  });

  it('DELETE removes the current session\'s show folder and sends show:cleared', async () => {
    const [left] = (await api.call('GET', showUrl())).body.posts;
    const r = await api.call('DELETE', showUrl());
    assert.deepEqual(b.state.removed.at(-1), { sessionId: B, paths: [path.join(showDir(B), `${left.id}.md`)] });
    assert.equal(r.status, 204);
    assert.equal(fs.existsSync(showDir(B)), false);
    assert.ok(fs.existsSync(showDir(A)));
    assert.deepEqual(b.events.at(-1), { type: 'show:cleared', terminalId: TERMINAL, sessionId: B });
    assert.deepEqual((await api.call('GET', showUrl())).body, { sessionId: B, posts: [] });
  });
});

describe('dock route', () => {
  let root;
  let b;
  let api;
  const dock = (body, token, terminalId = TERMINAL) => api.call('POST', `/api/terminals/${terminalId}/dock`, body, token);

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-dock-'));
    b = board(root);
    api = await serve(b.app);
  });

  after(() => {
    api.server.close();
    b.store.prune(() => false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('asks the pages only for a card and an add-on that exist', async () => {
    assert.deepEqual(await dock({ item: 'card', action: 'show' }), { status: 404, body: { error: 'no show cards' } });
    const { body: post } = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan' });
    assert.equal((await dock({ item: 'card', action: 'show', id: UNKNOWN })).status, 404);
    assert.equal((await dock({ item: 'addon', action: 'show', id: 'a9' })).status, 404);
    assert.deepEqual(b.state.asked, []);
    assert.deepEqual(await dock({ item: 'card', action: 'show', id: post.id, place: 'dock' }), { status: 200, body: { status: 'shown' } });
    await dock({ item: 'card', action: 'hide' });
    await dock({ item: 'addon', action: 'show', id: 'a1' });
    const event = { type: 'dock:view', terminalId: TERMINAL };
    assert.deepEqual(JSON.parse(JSON.stringify(b.state.asked)), [
      { ...event, item: 'card', action: 'show', target: post.id, place: 'dock' },
      { ...event, item: 'card', action: 'hide' },
      { ...event, item: 'addon', action: 'show', target: 'a1' },
    ]);
  });

  it('takes an add-on, and no card, for a session with no terminal', async () => {
    const session = (body, token) => api.call('POST', `/api/sessions/${B}/dock`, body, token);
    b.state.asked.length = 0;
    assert.equal((await session({ item: 'addon', action: 'show', id: 'a1' })).status, 200);
    assert.equal((await session({ item: 'addon', action: 'hide' })).status, 200);
    const refused = [
      await session({ item: 'addon', action: 'show', id: 'a9' }),
      await session({ item: 'card', action: 'hide' }),
      await session({ item: 'addon', action: 'hide' }, 'bad'),
    ];
    assert.deepEqual(refused.map((x) => x.status), [404, 400, 401]);
    const event = { type: 'dock:view', sessionId: B, item: 'addon' };
    assert.deepEqual(JSON.parse(JSON.stringify(b.state.asked)), [{ ...event, action: 'show', target: 'a1' }, { ...event, action: 'hide' }]);
  });

  it('needs the token and a live terminal, and refuses a bad body', async () => {
    assert.equal((await dock({ item: 'card', action: 'hide' }, 'bad')).status, 401);
    assert.equal((await dock({ item: 'card', action: 'hide' }, TOKEN, OTHER_TERMINAL)).status, 404);
    for (const bad of [
      {}, { item: 'pane', action: 'show' }, { item: 'card', action: 'toggle' }, { item: 'card', action: 'hide', id: 'x' },
      { item: 'card', action: 'show', id: 3 }, { item: 'card', action: 'show', place: 'left' }, { item: 'card', action: 'hide', place: 'dock' },
      { item: 'addon', action: 'show' }, { item: 'addon', action: 'show', id: 'a1', place: 'dock' },
    ]) assert.equal((await dock(bad)).status, 400, JSON.stringify(bad));
  });
});

describe('show claims', () => {
  let root;
  let b;
  let api;

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-show-claim-'));
    b = board(root);
    api = await serve(b.app);
  });

  after(() => {
    api.server.close();
    b.store.prune(() => false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const refreshes = (id, since) => b.events.slice(since).filter((e) => e.id === id && e.type === 'show:posted');

  it('names a file it does not create, and the card waits for it', async () => {
    const r = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan' });
    assert.equal(r.status, 200);
    assert.equal(r.body.path, path.join(root, A, 'scratchpad', '.cck', 'show', `${r.body.id}.md`));
    assert.equal(fs.existsSync(r.body.path), false);
    const got = await api.call('GET', `${showUrl()}/${r.body.id}`);
    assert.equal(got.body.waiting, true);
    assert.equal(got.body.content, null);
  });

  it('refreshes the card on each write, once per settled save', async () => {
    const { body: claim } = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan' });
    const since = b.events.length;
    fs.writeFileSync(claim.path, '# v1');
    fs.appendFileSync(claim.path, '\nmore');
    assert.ok(await until(() => refreshes(claim.id, since).length === 1));
    const ev = refreshes(claim.id, since)[0];
    assert.deepEqual(ev, { type: 'show:posted', terminalId: TERMINAL, sessionId: A, id: claim.id, title: 'Plan', key: 'plan', index: 1, count: 1, replaced: true });
    assert.equal((await api.call('GET', `${showUrl()}/${claim.id}`)).body.content, '# v1\nmore');

    const before = (await api.call('GET', showUrl())).body.posts[0].updatedAt;
    await new Promise((r) => setTimeout(r, 20));
    fs.writeFileSync(claim.path, '# v2');
    assert.ok(await until(() => refreshes(claim.id, since).length === 2));
    assert.notEqual((await api.call('GET', showUrl())).body.posts[0].updatedAt, before);
  });

  it('keeps the file on a second claim with the same key, and renames it for a new kind', async () => {
    const { body: md } = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan' });
    assert.equal(fs.readFileSync(md.path, 'utf8'), '# v2');
    const { body: html } = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan', kind: 'html' });
    assert.equal(html.id, md.id);
    assert.equal(html.path, md.path.replace(/\.md$/, '.html'));
    assert.equal(fs.existsSync(md.path), false);
    assert.equal(fs.readFileSync(html.path, 'utf8'), '# v2');
  });

  it('keeps the claimed file when it is posted back as the file of the same key', async () => {
    const { body: claim } = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan', kind: 'html' });
    const asFile = await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan', kind: 'html', file: claim.path });
    assert.equal(asFile.status, 200);
    assert.equal(asFile.body.path, claim.path);
    assert.equal(fs.readFileSync(claim.path, 'utf8'), '# v2');
    assert.equal((await api.call('GET', showUrl())).body.posts[0].file, null);
    await api.call('POST', showUrl(), { sessionId: A, title: 'Plan', key: 'plan', kind: 'html' });
    assert.equal(fs.readFileSync(claim.path, 'utf8'), '# v2');
  });
});

describe('show claims after the scratchpad moves', () => {
  it('keeps every card, and refreshes claims in the old and the new folder', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-show-move-'));
    const store = path.join(root, 'store', A);
    let scratch = path.join(root, 'old', A);
    const events = [];
    const s = createShowStore({
      onChange: () => {},
      resolveDir: (id) => (id === A ? store : null),
      scratchpadDirs: () => [scratch],
      onPosted: (e) => events.push(e),
    });
    const refreshed = async (post, text) => {
      const since = events.length;
      fs.writeFileSync(post.path, text);
      assert.ok(await until(() => events.slice(since).some((e) => e.id === post.id && e.replaced)));
    };
    try {
      const first = s.post(TERMINAL, { sessionId: A, title: 'One', key: 'one', kind: 'markdown' });
      assert.equal(path.dirname(first.path), scratch);
      await refreshed(first, '# one');

      scratch = path.join(root, 'new', A);
      const second = s.post(TERMINAL, { sessionId: A, title: 'Two', key: 'two', kind: 'markdown' });
      assert.equal(path.dirname(second.path), scratch);
      assert.deepEqual(s.list(TERMINAL).posts.map((p) => p.key), ['one', 'two']);
      assert.equal(s.get(TERMINAL, first.id).content, '# one');
      await refreshed(second, '# two');
      await refreshed(first, '# one again');

      const again = s.post(TERMINAL, { sessionId: A, title: 'One', key: 'one', kind: 'markdown' });
      assert.equal(again.path, path.join(scratch, `${first.id}.md`), 'a new claim of the same key moves its file to the current folder');
      assert.equal(fs.readFileSync(again.path, 'utf8'), '# one again');
      assert.equal(fs.existsSync(first.path), false);
    } finally {
      s.prune(() => false);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('adopts the posts an older cck kept in scratchpad folders, once', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-show-adopt-'));
    const store = path.join(root, 'store', A);
    const hash = path.join(root, 'hash', A);
    const slug = path.join(root, 'slug', A);
    const P1 = 'bbbbbbbb-0000-0000-0000-000000000001';
    const P2 = 'bbbbbbbb-0000-0000-0000-000000000002';
    const legacy = (dir, posts) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ sessionId: A, posts }));
      for (const p of posts) fs.writeFileSync(path.join(dir, `${p.id}.md`), `# ${dir}`);
    };
    const entry = (id, key) => ({ id, title: key, key, kind: 'markdown', file: null, base: null, updatedAt: '2026-11-03T00:00:00.000Z' });
    legacy(hash, [entry(P1, 'one')]);
    legacy(slug, [entry(P1, 'one'), entry(P2, 'two')]);
    const s = createShowStore({
      load: () => ({ [TERMINAL]: A }),
      onChange: () => {},
      resolveDir: (id) => (id === A ? store : null),
      scratchpadDirs: () => [hash, slug],
    });
    try {
      assert.deepEqual(s.list(TERMINAL).posts.map((p) => p.key), ['one', 'two']);
      assert.equal(s.get(TERMINAL, P1).content, `# ${hash}`, 'the first folder wins a post both hold');
      assert.equal(s.get(TERMINAL, P2).content, `# ${slug}`);

      s.clear(TERMINAL);
      assert.deepEqual(s.list(TERMINAL).posts, [], 'cleared posts are not adopted again');
      assert.equal(fs.existsSync(path.join(slug, `${P2}.md`)), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('show store', () => {
  it('drops saved entries that are not ids, and prunes terminals that are gone', () => {
    const store = createShowStore({
      load: () => ({ [TERMINAL]: A, [OTHER_TERMINAL]: B, junk: A, [`${TERMINAL}x`]: 'nope' }),
      onChange: () => {},
      resolveDir: () => null,
    });
    assert.equal(store.sessionOf(TERMINAL), A);
    assert.equal(store.sessionOf('junk'), null);
    assert.deepEqual(store.prune((id) => id === TERMINAL), { [TERMINAL]: A });
    assert.equal(store.sessionOf(OTHER_TERMINAL), null);
  });

  it('gives a session resumed in a new terminal its posts', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-show-resume-'));
    try {
      let saves = 0;
      const store = createShowStore({
        load: () => null,
        onChange: () => saves++,
        resolveDir: (id) => ([A, B].includes(id) ? path.join(root, id) : null),
        startedSession: (id) => ({ [OTHER_TERMINAL]: A, [UNKNOWN]: B })[id] ?? null,
      });
      store.post(TERMINAL, { sessionId: A, title: 'Plan', key: 'plan', kind: 'markdown', file: null });
      store.prune((id) => id !== TERMINAL);
      saves = 0;
      const { sessionId, posts } = store.list(OTHER_TERMINAL);
      assert.equal(sessionId, A);
      assert.deepEqual(posts.map((p) => p.key), ['plan']);
      assert.equal(saves, 1);
      assert.equal(store.sessionOf(UNKNOWN), null, 'a started session with no posts stays unmapped');
      assert.equal(saves, 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
