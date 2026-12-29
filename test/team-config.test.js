const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { scratchConfigDir, startServer } = require('./helpers/server');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

test('an old team config entry is read again only when the file changed', (t) => {
  const dir = scratchConfigDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  let now = 1e6;
  let reads = 0;
  const load = vm.runInNewContext(`${fn('cachedByMtime')}\n${fn('loadTeamConfig')}\nloadTeamConfig`, {
    teamConfigCache: new Map(),
    TEAM_CACHE_MAX: 10,
    MESSAGE_CACHE_TTL: 5000,
    evictStaleCache: () => {},
    teamConfigPath: () => file,
    statSync: fs.statSync,
    readFileSync: (...args) => {
      reads++;
      return fs.readFileSync(...args);
    },
    Date: { now: () => now },
    JSON,
  });
  assert.equal(load('a'), null);
  fs.writeFileSync(file, '{"name":"one"}');
  assert.equal(load('a').name, 'one');
  now += 6000;
  assert.equal(load('a').name, 'one');
  assert.equal(reads, 1);
  fs.writeFileSync(file, '{"name":"other"}');
  // Two writes this close can get the same file time.
  fs.utimesSync(file, 2000, 2000);
  now += 6000;
  assert.equal(load('a').name, 'other');
  assert.equal(reads, 2);
  fs.rmSync(file);
  now += 6000;
  assert.equal(load('a'), null);
});

test('the session list takes the tasks of a self-team that has a task folder', async (t) => {
  const dir = scratchConfigDir();
  const put = (rel, text) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const withTasks = 'aaaaaaaa-1111-4111-8111-111111111111';
  const without = 'bbbbbbbb-1111-4111-8111-111111111111';
  for (const id of [withTasks, without]) {
    const team = `session-${id.slice(0, 8)}`;
    put(`projects/-work/${id}.jsonl`, `${JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:00Z', cwd: '/work', sessionId: id, message: { role: 'user', content: 'x'.repeat(1200) } })}\n`);
    put(`teams/${team}/config.json`, JSON.stringify({ name: team, leadSessionId: id, members: [{ agentType: 'team-lead' }] }));
  }
  put('tasks/session-aaaaaaaa/1.json', JSON.stringify({ id: '1', subject: 'One', status: 'pending', blocks: [], blockedBy: [] }));
  const base = await startServer(t, dir);
  const list = await (await fetch(`${base}/api/sessions?limit=all`)).json();
  const counts = Object.fromEntries(list.map((s) => [s.id, s.taskCount]));
  assert.deepEqual(counts, { [withTasks]: 1, [without]: 0 });
});
