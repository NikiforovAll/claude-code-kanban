const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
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
    show: (...args) => cli(base, dir, ['show', ...args]),
    row: async () => {
      const { tabs, groups, splits } = JSON.parse((await cli(base, dir, ['list', '--json'])).out);
      return { tabs, groups: groups.map((g) => [g.name, g.ids.join()]), splits: splits.map((p) => `${p.l}|${p.r}`) };
    },
    tabs: async () => (await api('GET', `/api/panes/${S1}/row`)).order,
    config: (patch) => fs.writeFileSync(path.join(dir, '.cck', 'config.json'), JSON.stringify(patch)),
  };
}

describe('pane move', { concurrency: true }, () => {
  it('places a pane, the board and the terminal, with no page open', async (t) => {
    const b = await startBoard(t);
    const row = await b.tabs();
    const fixed = row.filter((id) => !id.startsWith('p'));
    const r = await b.move('three.md', '--before', 'one');
    assert.deepEqual(r, { code: 0, out: 'Moved pane p3 before pane p1 in session 11111111\n', err: '' });
    assert.deepEqual(await b.tabs(), [...fixed, 'p3', 'p1', 'p2']);
    assert.equal((await b.move('board', '--after=p1')).out, 'Moved the board after pane p1 in session 11111111\n');
    assert.deepEqual((await b.tabs()).filter((id) => id !== 'terminal'), ['p3', 'p1', 'board', 'p2']);
    assert.deepEqual((await b.api('GET', `/api/panes/${S1}`)).panes.map((p) => p.id), ['p3', 'p1', 'p2']);
    if (!fixed.includes('terminal')) return;
    assert.equal((await b.move('terminal', '--after', 'p2')).code, 0);
    assert.deepEqual(await b.tabs(), ['p3', 'p1', 'board', 'p2', 'terminal']);
  });

  it('starts from the First tab setting with no page open, until a tab moves', async (t) => {
    const b = await startBoard(t);
    const set = (value) => b.api('POST', '/api/config/first-tab', { value });
    const hasTerminal = (await b.tabs()).includes('terminal');
    const shown = (...ids) => ids.filter((id) => hasTerminal || id !== 'terminal');
    assert.deepEqual(await b.tabs(), shown('terminal', 'board', 'p1', 'p2', 'p3'));
    await set('board');
    assert.deepEqual((await b.row()).tabs, shown('board', 'terminal', 'p1', 'p2', 'p3'));
    await b.move('p3', '--after', 'board');
    const moved = shown('board', 'p3', 'terminal', 'p1', 'p2');
    assert.deepEqual(await b.tabs(), moved);
    await set('terminal');
    assert.deepEqual(await b.tabs(), moved);
    assert.deepEqual((await b.api('GET', `/api/panes/${S1}`)).row.order, ['board', 'p3', 'terminal', 'p1', 'p2']);
  });

  it('refuses the terminal where the board shows no Terminal tab, and keeps its place', async (t) => {
    const b = await startBoard(t);
    if (!(await b.tabs()).includes('terminal')) return t.skip('no terminal here');
    await b.move('terminal', '--after', 'p1');
    b.config({ terminalTab: { enabled: false } });
    assert.deepEqual(await b.tabs(), ['board', 'p1', 'p2', 'p3']);
    assert.match((await b.move('terminal', '--after', 'p2')).err, /no Terminal tab/);
    assert.equal((await b.move('p3', '--before', 'board')).code, 0);
    b.config({});
    assert.deepEqual(await b.tabs(), ['p3', 'board', 'p1', 'terminal', 'p2']);
  });

  it('saves a split and a group, which list shows and a move takes along', async (t) => {
    const b = await startBoard(t);
    await b.api('POST', `/api/panes/${S1}/p2/show`, { beside: 'p1' });
    await b.api('POST', `/api/panes/${S1}/group`, { ids: ['p3'], name: 'Docs' });
    const fixed = (await b.tabs()).filter((id) => !id.startsWith('p'));
    assert.deepEqual(await b.row(), { tabs: [...fixed, 'p1', 'p2', 'p3'], groups: [['Docs', 'p3']], splits: ['p1|p2'] });
    const out = (await b.list()).out;
    assert.match(out, /^ID +KIND +GROUP +SPLIT +TITLE +TARGET/);
    assert.match(out, /p1 +markdown +left of p2 +one/);
    assert.match(out, /p3 +markdown +Docs +three/);
    await b.move('p1', '--after', 'p3');
    assert.deepEqual(await b.row(), { tabs: [...fixed, 'p3', 'p1', 'p2'], groups: [['Docs', 'p3,p1,p2']], splits: ['p1|p2'] });
    await b.api('POST', `/api/panes/${S1}/p1/show`, { alone: true });
    assert.deepEqual((await b.row()).splits, []);
  });

  it('places add-on tabs in one session only', async (t) => {
    const b = await startBoard(t);
    const { addon } = await b.api('POST', '/api/addons', { scope: 'global', url: 'http://localhost:4301/', title: 'Tool 1', place: 'pane' });
    const fixed = (await b.tabs()).filter((id) => !/\d/.test(id));
    assert.deepEqual(await b.tabs(), [...fixed, addon.id, 'p1', 'p2', 'p3']);
    assert.equal((await b.move('Tool 1', '--after', 'p1')).out, `Moved add-on ${addon.id} after pane p1 in session 11111111\n`);
    assert.deepEqual(await b.tabs(), [...fixed, 'p1', addon.id, 'p2', 'p3']);
    assert.deepEqual((await b.api('GET', '/api/panes/other/row')).order, [...fixed, addon.id]);
  });

  it('keeps the place of an add-on that goes to the rail and back', async (t) => {
    const b = await startBoard(t);
    const { addon } = await b.api('POST', '/api/addons', { scope: 'global', url: 'http://localhost:4301/', title: 'Tool 1', defaultPlace: 'pane' });
    await b.move(addon.id, '--after', 'p1');
    const place = (to) => b.api('PUT', `/api/addons/${addon.id}/place`, { place: to, session: S1 });
    await place('rail');
    await b.move('p2', '--before', 'p1');
    assert.deepEqual((await b.tabs()).slice(-3), ['p2', 'p1', 'p3']);
    await place('pane');
    assert.deepEqual((await b.tabs()).slice(-4), ['p2', 'p1', addon.id, 'p3']);
  });

  it('keeps two changes sent at the same time', async (t) => {
    const b = await startBoard(t);
    const row = (change) => b.api('POST', `/api/panes/${S1}/row`, change);
    const got = await Promise.all([row({ kind: 'move', id: 'p3', near: 'p1', after: false }), row({ kind: 'split', l: 'p1', r: 'p2' }), row({ kind: 'move', id: 'p9', near: 'p1', after: false }), row({ kind: 'nope' })]);
    assert.deepEqual(got.map((r) => [r.status, r.code]), [[200, undefined], [200, undefined], [409, 'bad_change'], [409, 'bad_change']]);
    const { tabs, splits } = await b.row();
    assert.deepEqual([tabs.slice(-3), splits], [['p3', 'p1', 'p2'], ['p1|p2']]);
  });

  it('refuses what it cannot place, and changes nothing', async (t) => {
    const b = await startBoard(t);
    const { addon: rail } = await b.api('POST', '/api/addons', { scope: S1, url: 'http://localhost:4309/', title: 'Rail' });
    const was = await b.tabs();
    const cases = [
      [['p9', '--before', 'p1'], /No pane p9 in session/],
      [['p1', '--after', 'nope'], /^No (tab|pane) matches "nope"/],
      [['p1', '--after', 'one.md'], /^Both names are pane p1\./],
      [['p1', '--before', 'p2', '--after', 'p3'], /--before or --after, not both/],
      [['p1'], /--before <tab> or --after <tab>/],
      [['p1', '--after'], /--after needs a tab/],
      [[rail.id, '--after', 'p1'], /is an add-on on the rail\..*addon move a\d+ --place pane/],
    ];
    const got = await Promise.all(cases.map(([args]) => b.move(...args)));
    got.forEach((r, i) => {
      assert.equal(r.code, 1, cases[i][0].join(' '));
      assert.match(r.err, cases[i][1]);
    });
    assert.deepEqual(await b.tabs(), was);
    const rename = await b.api('PATCH', `/api/panes/${S1}/${rail.id}`, { title: 'New' });
    assert.deepEqual([rename.status, rename.error], [404, `${rail.id} is an add-on. Its tab keeps the add-on's title.`]);
    assert.match((await b.api('DELETE', `/api/panes/${S1}/${rail.id}`)).error, /Remove it with: .* addon rm a\d+$/);
    const post = (id, body) => b.api('POST', `/api/panes/${S1}/${id}/move`, body);
    const statuses = await Promise.all([
      post('p9', { near: 'p1', after: true }), post(rail.id, { near: 'p1', after: true }),
      post('p1', { near: 'p1', after: true }), post('p1', { near: 'p9', after: true }), post('p1', { near: 'p2' }), post('p1', { near: 'p2', after: false }),
    ]);
    assert.deepEqual(statuses.map((r) => [r.status, r.code]), [[404, 'no_pane'], [404, 'no_pane'], [400, 'bad_move'], [404, 'no_pane'], [400, 'bad_move'], [200, undefined]]);
  });

  it('leaves a closed tab where it is, and `pane show` brings it back, also as the other side of a split', async (t) => {
    const b = await startBoard(t);
    const { addon } = await b.api('POST', '/api/addons', { scope: S1, url: 'http://localhost:9/', title: 'Changes', place: 'pane' });
    const before = await b.tabs();
    const close = (id) => b.api('POST', `/api/panes/${S1}/row`, { kind: 'close', id });
    assert.equal((await close('terminal')).status, 409);
    assert.equal((await close('p1')).status, 409);
    await close(addon.id);
    await close('board');
    assert.deepEqual(await b.tabs(), before.filter((id) => id !== 'board' && id !== addon.id));
    assert.match((await b.move(addon.id, '--after', 'p1')).err, /is closed\. Bring it back with: claude-code-kanban pane show/);
    const list = (await b.list()).out;
    assert.match(list, /add-on \(closed\) +Changes/);
    assert.match(list, /board \(closed\)/);
    assert.deepEqual(JSON.parse((await b.list('--json')).out).closed, [addon.id, 'board']);
    assert.equal((await b.show('Changes')).code, 0);
    assert.deepEqual(await b.tabs(), before.filter((id) => id !== 'board'));
    await b.show('p1', '--beside', 'board');
    assert.deepEqual([await b.tabs(), (await b.row()).splits], [before, ['board|p1']]);
    await close(addon.id);
    for (const place of ['rail', 'pane']) await b.api('PUT', `/api/addons/${addon.id}/place`, { session: S1, place });
    assert.deepEqual(await b.tabs(), before, 'a move to a tab opens it');
  });
});
