const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { scratchConfigDir, startServer } = require('./helpers/server');

const S1 = '11111111-1111-4111-8111-111111111111';

function cli(base, dir, args) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, PORT: new URL(base).port };
  for (const k of ['CLAUDE_DIR', 'CCK_URL', 'CCK_TERMINAL_ID', 'PREVIEW_SESSION', 'CLAUDE_CODE_SESSION_ID']) delete env[k];
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, '../server.js'), 'pane', ...args, '--session', S1], { env }, (err, out, stderr) => resolve({ code: err?.code ?? 0, out, err: stderr }));
  });
}

async function startBoard(t) {
  const dir = scratchConfigDir();
  const cwd = path.join(dir, 'work');
  const project = path.join(dir, 'projects', 'work');
  for (const d of [cwd, project]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(project, `${S1}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: S1, cwd, timestamp: new Date().toISOString(), message: { role: 'user', content: 'x' } })}\n`);
  for (const f of ['one.md', 'two.md', 'three.md']) fs.writeFileSync(path.join(cwd, f), f);
  const base = await startServer(t, dir);
  const api = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  for (const f of ['one.md', 'two.md', 'three.md']) await api('POST', `/api/panes/${S1}`, { target: path.join(cwd, f) });
  return {
    api, dir,
    move: (...args) => cli(base, dir, ['move', ...args]),
    list: (...args) => cli(base, dir, ['list', ...args]),
    panes: async () => (await api('GET', `/api/panes/${S1}`)).panes.map((p) => p.id),
    tabs: async () => (await api('GET', `/api/addons?session=${S1}`)).tabs,
  };
}

describe('pane move', { concurrency: true }, () => {
  it('saves the pane order alone when the row has no add-on tab', async (t) => {
    const b = await startBoard(t);
    const r = await b.move('three.md', '--before', 'one');
    assert.deepEqual(r, { code: 0, out: 'Moved pane p3 before pane p1 in session 11111111\n', err: '' });
    assert.deepEqual([await b.panes(), await b.tabs()], [['p3', 'p1', 'p2'], []]);
    assert.equal((await b.move('p3', '--after=p2')).code, 0);
    assert.deepEqual(await b.panes(), ['p1', 'p2', 'p3']);
  });

  it('saves the row of a session with add-on tabs, and the pane order only when a pane moved', async (t) => {
    const b = await startBoard(t);
    const tab = async (scope, n) => (await b.api('POST', '/api/addons', { scope, url: `http://localhost:430${n}/`, title: `Tool ${n}`, place: 'pane' })).addon.id;
    const [a1, a2] = [await tab('global', 1), await tab(S1, 2)];
    assert.equal((await b.move('Tool 1', '--after', 'p1')).out, `Moved add-on ${a1} after pane p1 in session 11111111\n`);
    assert.deepEqual([await b.panes(), await b.tabs()], [['p1', 'p2', 'p3'], [a2, 'p1', a1, 'p2', 'p3']]);
    assert.deepEqual((await b.list()).out.trim().split('\n').slice(1).map((l) => l.split(' ')[0]), [a2, 'p1', a1, 'p2', 'p3']);
    assert.deepEqual(JSON.parse((await b.list('--json')).out).tabs, [a2, 'p1', a1, 'p2', 'p3']);
    await b.move('p3', '--before', a2);
    assert.deepEqual([await b.panes(), await b.tabs()], [['p3', 'p1', 'p2'], ['p3', a2, 'p1', a1, 'p2']]);
  });

  it('refuses what it cannot place, and changes nothing', async (t) => {
    const b = await startBoard(t);
    const { addon: rail } = await b.api('POST', '/api/addons', { scope: S1, url: 'http://localhost:4309/', title: 'Rail' });
    const cases = [
      [['p9', '--before', 'p1'], /^No tab matches "p9" in session 11111111\. It has: p1 one/],
      [['p1', '--after', 'nope'], /^No tab matches "nope"/],
      [['p1', '--after', 'one.md'], /^Both names are pane p1\./],
      [['p1', '--before', 'p2', '--after', 'p3'], /--before or --after, not both/],
      [['p1'], /--before <tab> or --after <tab>/],
      [['p1', '--after'], /--after needs a tab/],
      [['p1', '--after', 'terminal'], /keeps the place of the terminal tab/],
      [['board', '--after', 'p1'], /keeps the place of the board tab/],
      [[rail.id, '--after', 'p1'], /is an add-on on the rail, not a tab\..*addon move a\d+ --place pane/],
    ];
    const got = await Promise.all(cases.map(([args]) => b.move(...args)));
    got.forEach((r, i) => {
      assert.equal(r.code, 1, cases[i][0].join(' '));
      assert.match(r.err, cases[i][1]);
    });
    assert.deepEqual([await b.panes(), await b.tabs()], [['p1', 'p2', 'p3'], []]);
    const post = (id, body) => b.api('POST', `/api/panes/${S1}/${id}/move`, body);
    const statuses = await Promise.all([
      post('p9', { near: 'p1', after: true }), post(rail.id, { near: 'p1', after: true }),
      post('p1', { near: 'p1', after: true }), post('p1', { near: 'board', after: true }), post('p1', { near: 'p2' }), post('p1', { near: 'p2', after: false }),
    ]);
    assert.deepEqual(statuses.map((r) => [r.status, r.code]), [[404, 'no_pane'], [404, 'no_pane'], [400, 'bad_move'], [400, 'bad_move'], [400, 'bad_move'], [200, undefined]]);
  });

  it('says when the board server is too old for the place of an add-on, and still moves panes there', async () => {
    const sent = [];
    const pane = (id) => ({ id, kind: 'url', title: id, target: `http://localhost/${id}` });
    const srv = http.createServer((req, res) => {
      req.resume();
      if (req.method !== 'GET') sent.push(`${req.method} ${req.url}`);
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/api/session/resolve')) return res.end(JSON.stringify({ id: S1 }));
      if (req.url.startsWith('/api/addons')) return res.end(JSON.stringify({ global: [{ id: 'a1', title: 'Tool', url: 'http://localhost:1/', place: 'pane' }], session: [], params: {} }));
      if (req.url.endsWith('/move')) res.statusCode = 404;
      res.end(JSON.stringify({ panes: [pane('p1'), pane('p2')] }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const dir = scratchConfigDir();
    try {
      const old = await cli(base, dir, ['move', 'a1', '--after', 'p1']);
      assert.equal(old.code, 1);
      assert.match(old.err, /too old to save the place of an add-on tab\. Restart the board/);
      assert.deepEqual(sent, []);
      const r = await cli(base, dir, ['move', 'p1', '--after', 'p2']);
      assert.equal(r.code, 0, r.err);
      assert.match(r.err, /^note: the order is saved, but this board server is older than `pane move`/);
      assert.deepEqual(sent, [`PATCH /api/panes/${S1}`, `POST /api/panes/${S1}/p1/move`]);
    } finally {
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
