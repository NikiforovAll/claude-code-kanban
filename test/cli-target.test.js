const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', 'server.js');

function tempConfigDir(beacon, token) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-cli-'));
  if (beacon) {
    fs.mkdirSync(path.join(dir, '.cck'));
    fs.writeFileSync(path.join(dir, '.cck', 'server.json'), JSON.stringify(beacon));
  }
  if (token) {
    fs.mkdirSync(path.join(dir, '.cck', 'terminal-tokens'));
    fs.writeFileSync(path.join(dir, '.cck', 'terminal-tokens', `${beacon.port}.json`), JSON.stringify({ pid: process.pid, token }));
  }
  return dir;
}

function runCli(args, env) {
  const clean = { ...process.env };
  delete clean.PORT;
  delete clean.CLAUDE_DIR;
  delete clean.CCK_URL;
  return new Promise((resolve) => {
    execFile(process.execPath, [SERVER, ...args], { env: { ...clean, ...(env.CLAUDE_CONFIG_DIR && { CCK_ADDON_PORTS_FILE: path.join(env.CLAUDE_CONFIG_DIR, 'addon-ports.json') }), ...env } }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

describe('CLI server resolution', { concurrency: true }, () => {
  it('reaches the server named by the config dir beacon', async () => {
    const hits = [];
    const srv = http.createServer((req, res) => {
      hits.push(req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end('{"sticky":[],"pinned":[]}');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid });
      await runCli(['project', 'list', '--json'], { CLAUDE_CONFIG_DIR: dir });
      assert.deepEqual(hits, ['/api/projects']);
    } finally {
      srv.close();
    }
  });

  it('refuses a beacon whose server is dead instead of falling back to 3541', async () => {
    const hits = [];
    const srv = http.createServer((req, res) => { hits.push(req.url); res.end('[]'); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const child = spawn(process.execPath, ['-e', '']);
      await new Promise((r) => child.on('exit', r));
      const dir = tempConfigDir({ port: srv.address().port, pid: child.pid });
      const { code, stderr } = await runCli(['session', 'list'], { CLAUDE_CONFIG_DIR: dir });
      assert.equal(code, 1);
      assert.match(stderr, /Cannot reach cck server for .+cck-cli-.+: its server\.json names a server that is no longer running/);
      assert.deepEqual(hits, []);
    } finally {
      srv.close();
    }
  });

  it('lets PORT win over a dead beacon', async () => {
    const dir = tempConfigDir({ port: 9, pid: 999999999 });
    const { stderr } = await runCli(['session', 'list'], { CLAUDE_CONFIG_DIR: dir, PORT: '1' });
    assert.match(stderr, /on port 1\b/);
  });

  it('uses CCK_URL before the beacon', async () => {
    const hits = [];
    const srv = http.createServer((req, res) => {
      hits.push(req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end('[]');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: 9, pid: 999999999 });
      const { code } = await runCli(['project', 'list', '--json'], {
        CLAUDE_CONFIG_DIR: dir,
        CCK_URL: `http://127.0.0.1:${srv.address().port}/`,
      });
      assert.equal(code, 0);
      assert.deepEqual(hits, ['/api/projects']);
    } finally {
      srv.close();
    }
  });

  it('sends dispatch start the token of the board it reaches', async () => {
    const seen = [];
    const board = () => http.createServer((req, res) => {
      seen.push({ port: req.socket.localPort, token: req.headers['x-terminal-token'] });
      res.setHeader('Content-Type', 'application/json');
      res.end('{"session":"s1","cwd":"."}');
    });
    const boards = [board(), board()];
    await Promise.all(boards.map((s) => new Promise((r) => s.listen(0, '127.0.0.1', r))));
    try {
      const [ownerPort, pinnedPort] = boards.map((s) => s.address().port);
      const dir = tempConfigDir({ port: ownerPort, pid: process.pid });
      const tokens = path.join(dir, '.cck', 'terminal-tokens');
      fs.mkdirSync(tokens);
      for (const [port, token] of [[ownerPort, 'owner-token'], [pinnedPort, 'pinned-token']]) {
        fs.writeFileSync(path.join(tokens, `${port}.json`), JSON.stringify({ pid: process.pid, token }));
      }
      const start = ['dispatch', 'start', '--spec', 'x', '--cwd', dir, '--group', 'g'];
      assert.equal((await runCli(start, { CLAUDE_CONFIG_DIR: dir })).code, 0);
      assert.equal((await runCli(start, { CLAUDE_CONFIG_DIR: dir, CCK_URL: `http://127.0.0.1:${pinnedPort}` })).code, 0);
      assert.deepEqual(seen, [{ port: ownerPort, token: 'owner-token' }, { port: pinnedPort, token: 'pinned-token' }]);
    } finally {
      for (const s of boards) s.close();
    }
  });

  it('passes the args after -- to claude and keeps them out of its own flags', async () => {
    let body;
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        body = JSON.parse(raw);
        res.setHeader('Content-Type', 'application/json');
        res.end('{"session":"s1","cwd":"."}');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid }, 't');
      const argv = ['dispatch', 'start', '--spec', 'x', '--cwd', dir, '--name', 'a', '--group', 'g', '--', '--permission-mode', 'auto', '--worktree'];
      assert.equal((await runCli(argv, { CLAUDE_CONFIG_DIR: dir })).code, 0);
      assert.deepEqual(body.claudeArgs, ['--permission-mode', 'auto', '--worktree']);
      assert.equal(body.name, 'a');
      assert.equal(body.worktree, false);
    } finally {
      srv.close();
    }
  });

  it('dispatch start takes one of --child or --group', async () => {
    const parent = '11111111-1111-4111-8111-111111111111';
    const bodies = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        bodies.push(JSON.parse(raw));
        res.setHeader('Content-Type', 'application/json');
        res.end('{"session":"s1","cwd":"."}');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid }, 't');
      const base = ['dispatch', 'start', '--spec', 'x', '--cwd', dir];
      const env = { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: parent };

      const child = await runCli([...base, '--child'], env);
      assert.equal(child.code, 0);
      assert.match(child.stdout, /\[child\]/);
      assert.deepEqual([bodies[0].child, bodies[0].group, bodies[0].parent], [true, null, parent]);

      const neither = await runCli(base, env);
      assert.equal(neither.code, 1);
      assert.match(neither.stderr, /Pass one of --child .+ or --group/);
      const both = await runCli([...base, '--child', '--group', 'g'], env);
      assert.equal(both.code, 1);
      assert.match(both.stderr, /Pass one of --child/);
      const outside = await runCli([...base, '--child'], { ...env, CLAUDE_CODE_SESSION_ID: '' });
      assert.equal(outside.code, 1);
      assert.match(outside.stderr, /--child runs only inside a Claude Code session/);
      assert.equal(bodies.length, 1);
    } finally {
      srv.close();
    }
  });

  it('dispatch resume --fork copies the calling session, or the one named', async () => {
    const self = '11111111-1111-4111-8111-111111111111';
    const other = 'aaaa1111-0000-4000-8000-000000000001';
    const posts = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST') {
          posts.push({ url: req.url, body: JSON.parse(raw) });
          return res.end(JSON.stringify({ session: 's1', name: 'fix', cwd: '.', forkOf: self }));
        }
        if (req.url !== '/api/session/resolve?id=aaaa') res.statusCode = 404;
        res.end(JSON.stringify({ id: other }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid }, 't');
      const env = { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: self, CLAUDE_CODE_TASK_LIST_ID: '' };
      const fork = ['dispatch', 'resume', '--fork'];
      const own = await runCli([...fork, '--name', 'fix', '--task-list', '--spec', 'do it', '--', '--permission-mode', 'auto'], env);
      assert.equal(own.code, 0);
      assert.match(own.stdout, new RegExp(`Started session s1 \\(fix\\) in \\., a copy of ${self}`));
      assert.equal(posts[0].url, `/api/dispatch/${self}/fork`);
      assert.deepEqual(posts[0].body, { spec: 'do it', name: 'fix', taskList: self, claudeArgs: ['--permission-mode', 'auto'], parent: self });
      assert.equal((await runCli([...fork, 'aaaa', '--spec', 'x'], env)).code, 0);
      assert.equal(posts[1].url, `/api/dispatch/${other}/fork`);
      assert.equal((await runCli(['dispatch', 'resume', other, '--', '--permission-mode', 'auto'], env)).code, 0);
      assert.equal(posts[2].url, `/api/dispatch/${other}/resume`);
      assert.deepEqual(posts[2].body.claudeArgs, ['--permission-mode', 'auto']);

      const refused = [
        [fork, /--fork needs --spec/],
        [[...fork, '--spec', 'x', '--worktree'], /takes no --cwd or --worktree/],
        [[...fork, 'zzzz', '--spec', 'x'], /No session matches: zzzz/],
        [['dispatch', 'resume', other, '--spec', 'x', '--task-list'], /--task-list needs --fork/],
      ];
      for (const [argv, why] of refused) {
        const r = await runCli(argv, env);
        assert.equal(r.code, 1);
        assert.match(r.stderr, why);
      }
      assert.match((await runCli([...fork, '--spec', 'x'], { ...env, CLAUDE_CODE_SESSION_ID: '' })).stderr, /needs a session id outside/);
      assert.equal(posts.length, 3);
    } finally {
      srv.close();
    }
  });

  it('dispatch end ends one of this session\'s dispatches, by id prefix or name', async () => {
    const parent = '11111111-1111-4111-8111-111111111111';
    const running = [
      { session: 'aaaa1111-0000-4000-8000-000000000001', name: 'api-worker', startedAt: 1 },
      { session: 'aaaa2222-0000-4000-8000-000000000002', name: 'ui-worker', startedAt: 2 },
    ];
    const seen = [];
    const srv = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers['x-terminal-token'] || ''}`.trim());
      if (req.method === 'DELETE') return res.writeHead(204).end();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ running }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid }, 't');
      const env ={ CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: parent };
      const list = `GET /api/dispatch?parent=${parent}`;

      const byName = await runCli(['dispatch', 'end', '--name', 'api-worker'], env);
      assert.equal(byName.code, 0);
      assert.match(byName.stdout, /Ended session aaaa1111-/);
      assert.deepEqual(seen.splice(0), [list, `DELETE /api/terminals/${running[0].session} t`]);

      assert.equal((await runCli(['dispatch', 'end', 'aaaa2222'], env)).code, 0);
      assert.deepEqual(seen.splice(0), [list, `DELETE /api/terminals/${running[1].session} t`]);

      const ambiguous = await runCli(['dispatch', 'end', 'aaaa'], env);
      assert.equal(ambiguous.code, 1);
      assert.match(ambiguous.stderr, /"aaaa" matches 2 dispatches:\n {2}aaaa2222-.+ui-worker\n {2}aaaa1111-.+api-worker/);
      const unknown = await runCli(['dispatch', 'end', '--name', 'nope'], env);
      assert.equal(unknown.code, 1);
      assert.match(unknown.stderr, /No running dispatch matches "nope"/);
      assert.deepEqual(seen.splice(0), [list, list]);

      const none = await runCli(['dispatch', 'end'], env);
      assert.equal(none.code, 1);
      assert.match(none.stdout, /Usage: claude-code-kanban dispatch end/);
      const both = await runCli(['dispatch', 'end', 'aaaa1111', '--name', 'api-worker'], env);
      assert.equal(both.code, 1);
      assert.match(both.stderr, /Give one of <session id or prefix> or --name/);
      assert.deepEqual(seen, []);
    } finally {
      srv.close();
    }
  });

  it('terminal list shows every terminal, newest first, and hints at dispatch end for its own', async () => {
    const self = '11111111-1111-4111-8111-111111111111';
    const sessions = [
      { id: 'aaaa1111-0000-4000-8000-000000000001', mode: 'resume', cwd: 'C:/a', startedAt: Date.now() - 60000, kanbot: true },
      { id: 'aaaa2222-0000-4000-8000-000000000002', mode: 'new', cwd: 'C:/b', name: 'api-worker', startedAt: Date.now() - 1000, dispatched: { parent: self } },
      { id: 'aaaa3333-0000-4000-8000-000000000003', mode: 'new', cwd: 'C:/c', startedAt: Date.now() - 5000, dispatched: { parent: null } },
      { id: 'aaaa4444-0000-4000-8000-000000000004', mode: 'shell', cwd: 'C:/d', startedAt: Date.now() - 9000 },
    ];
    const seen = [];
    const srv = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sessions }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir({ port: srv.address().port, pid: process.pid });
      const mine = await runCli(['terminal', 'list'], { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: self });
      assert.equal(mine.code, 0);
      const lines = mine.stdout.trim().split('\n');
      assert.match(lines[0], /^SESSION\s+AGE\s+KIND\s+NAME\s+CWD$/);
      assert.match(lines[1], /^aaaa2222-\S+\s+\S+\s+dispatch \(yours\)\s+api-worker\s+C:\/b$/);
      assert.match(lines[2], /^aaaa3333-\S+\s+\S+\s+dispatch\s+-\s+C:\/c$/);
      assert.match(lines[3], /^aaaa4444-\S+\s+\S+\s+shell\s+/);
      assert.match(lines[4], /^aaaa1111-\S+\s+\S+\s+kanbot\s+/);
      assert.match(mine.stdout, /dispatch end <session>/);

      const other = await runCli(['terminal', 'list'], { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: '' });
      assert.doesNotMatch(other.stdout, /yours|dispatch end/);

      const json = await runCli(['terminal', 'list', '--json'], { CLAUDE_CONFIG_DIR: dir });
      assert.deepEqual(JSON.parse(json.stdout).map((t) => t.id.slice(0, 8)), ['aaaa2222', 'aaaa3333', 'aaaa4444', 'aaaa1111']);
      assert.deepEqual([...new Set(seen)], ['GET /api/terminals']);
    } finally {
      srv.close();
    }
  });

  it('names the config dir when the server is unreachable', async () => {
    const dir = tempConfigDir();
    const { code, stderr } = await runCli(['session', 'list'], { CLAUDE_CONFIG_DIR: dir, PORT: '1' });
    assert.notEqual(code, 0);
    assert.match(stderr, /Cannot reach cck server for .+cck-cli-.+ on port 1\b/);
  });
});

describe('CLI help', { concurrency: true }, () => {
  const env = () => ({ CLAUDE_CONFIG_DIR: tempConfigDir(), PORT: '1' });

  it('lists commands at the top, verbs one level down, flags at the leaf', async () => {
    const top = await runCli(['--help'], env());
    assert.equal(top.code, 0);
    assert.match(top.stdout, /session\s+.+\(map, list, search, open/);
    assert.doesNotMatch(top.stdout, /--project <name>/);
    assert.match(top.stdout, /help <command> <subcommand>/);
    for (const flag of ['--port', '--open', '--dir', '--enable-terminal', '--terminal-shell', '--host', '--allowed-hosts', '--<app>-url', '--install', '--uninstall', '--yes']) {
      assert.ok(top.stdout.includes(`  ${flag}`) || top.stdout.includes(`, ${flag}`), `top help lists ${flag}`);
    }
    const noun = await runCli(['help', 'task'], env());
    assert.match(noun.stdout, /Subcommands:\n\s+list/);
    const leaf = await runCli(['help', 'session', 'search'], env());
    assert.equal(leaf.code, 0);
    assert.match(leaf.stdout, /Usage: claude-code-kanban session search <text>/);
    assert.match(leaf.stdout, /Examples:\n\s+claude-code-kanban session search/);
    const flag = await runCli(['task', 'list', '--help'], env());
    assert.match(flag.stdout, /--status <s>/);
  });

  it('exits non-zero on a noun without a verb, but not with --help', async () => {
    assert.equal((await runCli(['session'], env())).code, 1);
    assert.equal((await runCli(['session', '--help'], env())).code, 0);
  });
});

describe('CLI argument parsing', { concurrency: true }, () => {
  const env = () => ({ CLAUDE_CONFIG_DIR: tempConfigDir(), PORT: '1', PREVIEW_SESSION: '', CLAUDE_CODE_SESSION_ID: '' });
  const usage = (cmd) => new RegExp(`Usage: claude-code-kanban ${cmd}`);

  for (const [args, cmd] of [
    [['session', 'search'], 'session search'],
    [['session', 'view'], 'session view'],
    [['session', 'plan'], 'session plan'],
    [['session', 'agents'], 'session agents'],
    [['task', 'list'], 'task list'],
  ]) {
    it(`prints leaf help for ${args.join(' ')} without arguments`, async () => {
      const { code, stdout } = await runCli(args, env());
      assert.equal(code, 1);
      assert.match(stdout, usage(cmd));
    });
  }

  it('rejects search text shorter than 3 characters', async () => {
    const { code, stderr } = await runCli(['session', 'search', 'ab'], env());
    assert.equal(code, 1);
    assert.match(stderr, /at least 3 characters[\s\S]*help session search/);
  });

  it('rejects a bad search --limit', async () => {
    const { code, stderr } = await runCli(['session', 'search', 'login', '--limit', '0'], env());
    assert.equal(code, 1);
    assert.match(stderr, /Invalid --limit value: 0/);
  });

  it('takes one task source only', async () => {
    const { code, stderr } = await runCli(['task', 'list', 'abc', '--all'], env());
    assert.equal(code, 1);
    assert.match(stderr, /one of <session>, --project or --all[\s\S]*help task list/);
  });

  it('lists the tasks of the calling session by default', async () => {
    const hits = [];
    const srv = http.createServer((req, res) => {
      hits.push(req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end(req.url.startsWith('/api/session/resolve') ? '{"id":"aaaa1111-full"}' : '[{"id":"1","status":"pending","subject":"Fix login"}]');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const own = { ...env(), PORT: String(srv.address().port), CLAUDE_CODE_SESSION_ID: 'aaaa1111-full' };
      const { code, stdout } = await runCli(['task', 'list'], own);
      assert.equal(code, 0);
      assert.match(stdout, /^Session aaaa1111\n[\s\S]*Fix login/);
      assert.deepEqual(hits, ['/api/session/resolve?id=aaaa1111-full', '/api/sessions/aaaa1111-full']);
      assert.equal(JSON.parse((await runCli(['task', 'list', '--json'], own)).stdout).length, 1);
      hits.length = 0;
      await runCli(['task', 'list', '--all'], own);
      assert.deepEqual(hits, ['/api/tasks/all']);
    } finally {
      srv.close();
    }
  });

  it('does not fall back to the calling session when --project has no path', async () => {
    const own = { ...env(), CLAUDE_CODE_SESSION_ID: 'aaaa1111' };
    for (const { code, stderr } of await Promise.all(['--project', '--project='].map((flag) => runCli(['task', 'list', flag], own)))) {
      assert.equal(code, 1);
      assert.match(stderr, /--project needs a path/);
    }
  });

  it('wants a value for --status', async () => {
    const { code, stderr } = await runCli(['task', 'list', '--all', '--status'], env());
    assert.equal(code, 1);
    assert.match(stderr, /--status needs a value/);
  });

  it('reaches the server for task list --all and project list', async () => {
    for (const args of [['task', 'list', '--all'], ['project', 'list']]) {
      const { code, stderr } = await runCli(args, env());
      assert.equal(code, 1);
      assert.match(stderr, /Cannot reach cck server/);
    }
  });

  it('doc list needs a session', async () => {
    const { code, stderr } = await runCli(['doc', 'list'], { ...env(), PREVIEW_SESSION: '', CLAUDE_CODE_SESSION_ID: '' });
    assert.equal(code, 1);
    assert.match(stderr, /--session is required[\s\S]*help doc list/);
  });

  it('refuses a word the command has no use for', async () => {
    const own = { ...env(), CLAUDE_CODE_SESSION_ID: 'aaaa1111' };
    const [doc, group, value] = await Promise.all([
      runCli(['doc', 'list', 'bbbb2222'], own),
      runCli(['group', 'list', 'presales'], own),
      runCli(['session', 'list', '--limit', '5'], own),
    ]);
    assert.equal(doc.code, 1);
    assert.match(doc.stderr, /Unexpected argument bbbb2222; name a session with --session <id>/);
    assert.equal(group.code, 1);
    assert.match(group.stderr, /Unexpected argument presales\n/);
    assert.match(value.stderr, /Cannot reach cck server/);
  });

  it('session view, plan and agents default to the calling session', async () => {
    const seen = [];
    const session = {
      id: 'abcdef12-full',
      autoCompact: { window: 250000, pct: null },
      contextStatus: { context_window: { context_window_size: 1000000, used_percentage: 10, total_input_tokens: 100900 } },
    };
    const srv = http.createServer((req, res) => {
      seen.push(req.url);
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
      if (req.url.endsWith('/plan')) return res.end('{"content":"# Plan"}');
      if (req.url.endsWith('/agents')) return res.end('{"agents":[]}');
      if (req.url.startsWith('/api/rate-limits')) return res.end('{}');
      res.end(JSON.stringify([session]));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const own = { ...env(), PORT: String(srv.address().port), CLAUDE_CODE_SESSION_ID: 'abcdef' };
      const [view, plan, agents] = await Promise.all(['view', 'plan', 'agents'].map((verb) => runCli(['session', verb], own)));
      assert.match(view.stdout, /Context: 40% used · 100\.0k of 250\.0k before auto-compact \(model window 1M\)/);
      assert.equal(plan.stdout, '# Plan\n');
      assert.match(agents.stdout, /No agents for session abcdef12/);
      assert.equal(seen.filter((u) => u.startsWith('/api/session/resolve?id=abcdef')).length, 3);
    } finally {
      srv.close();
    }
  });

  it('pane verbs call the pane routes of the resolved session', async () => {
    const seen = [];
    const pane = { id: 'p1', kind: 'url', target: 'http://localhost:8228/', title: 'Sideshow', addedAt: 1 };
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${raw}`.trim());
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
        if (req.method === 'POST') return res.end(JSON.stringify({ pane, added: true, layout: {} }));
        if (req.method === 'DELETE') return res.end('{"layout":{}}');
        if (req.method === 'PATCH') return res.end(JSON.stringify({ layout: { panes: [{ ...pane, title: JSON.parse(raw).title }] } }));
        if (req.url.endsWith('/framing')) return res.end('{"frameable":false}');
        if (req.url.startsWith('/api/addons')) return res.end('{"global":[],"session":[]}');
        if (req.url.endsWith('/row')) return res.end('{"order":["board","p1"],"groups":[],"splits":[]}');
        res.end(JSON.stringify({ rev: 1, panes: [pane], updatedAt: 1 }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const cliEnv = { CLAUDE_CONFIG_DIR: tempConfigDir(), PORT: String(srv.address().port) };
      const run = (args) => runCli(['pane', ...args, '--session', 'abcdef'], cliEnv);
      const [add, rm, list, rename] = await Promise.all([
        run(['add', 'http://localhost:8228', '--title', 'Sideshow']),
        run(['rm', 'p1']),
        run(['list']),
        run(['rename', 'p1', 'Release plan']),
      ]);
      assert.equal(rename.code, 0, rename.stderr);
      assert.equal(rename.stdout.trim(), 'p1  Release plan');
      assert.equal(add.code, 0, add.stderr);
      assert.match(add.stdout, /^p1 {2}Sideshow\nnote: localhost:8228 refuses framing/);
      assert.equal(rm.code, 0, rm.stderr);
      assert.match(list.stdout, /ID +KIND +TITLE +TARGET\nboard .*\np1 +url +Sideshow +http:\/\/localhost:8228\//);
      assert.deepEqual(seen.filter((s) => !s.includes('/resolve')).sort(), [
        'DELETE /api/panes/abcdef12-full/p1',
        'GET /api/addons?session=abcdef12-full',
        'GET /api/panes/abcdef12-full',
        'GET /api/panes/abcdef12-full/p1/framing',
        'GET /api/panes/abcdef12-full/row',
        'PATCH /api/panes/abcdef12-full/p1 {"title":"Release plan"}',
        'POST /api/panes/abcdef12-full {"target":"http://localhost:8228/","title":"Sideshow"}',
      ]);
    } finally {
      srv.close();
    }
  });

  it('pane add takes several files and shows the first one added', async () => {
    const seen = [];
    let n = 0;
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
        const { target, ids, name, beside, alone } = JSON.parse(raw);
        const place = beside ? `beside ${beside}` : alone ? 'alone' : '';
        seen.push(`${req.url} ${target ? path.basename(target) : ids ? `${ids} ${name}` : place}`.trim());
        if (target?.endsWith('missing.md')) {
          res.statusCode = 404;
          return res.end('{"error":"File not found"}');
        }
        if (req.url.endsWith('/show')) return res.end(JSON.stringify({ success: true, tabs: 1, ...(beside === 'terminal' && { noSplit: true }) }));
        res.end(JSON.stringify({ pane: { id: `p${++n}`, kind: 'markdown', target, title: 'T' }, added: true }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const cliEnv = { CLAUDE_CONFIG_DIR: tempConfigDir(), PORT: String(srv.address().port) };
      const run = (args) => runCli(['pane', ...args, '--session', 'abcdef'], cliEnv);
      const add = await run(['add', 'missing.md', 'a.md', 'b.md', '--show', '--group', 'Auth']);
      assert.equal(add.code, 1);
      assert.match(add.stderr, /missing\.md failed \(404\)/);
      const panes = '/api/panes/abcdef12-full';
      assert.deepEqual(seen, [`${panes} missing.md`, `${panes} a.md`, `${panes} b.md`, `${panes}/group p1,p2 Auth`, `${panes}/p1/show`]);
      seen.length = 0;
      const [show, titled] = await Promise.all([run(['show', 'board']), run(['add', 'a.md', 'b.md', '--title', 'X'])]);
      assert.equal(show.code, 0, show.stderr);
      assert.equal(titled.code, 1);
      assert.match(titled.stderr, /--title needs a single target/);
      assert.deepEqual(seen, [`${panes}/board/show`]);
      seen.length = 0;
      const split = await run(['add', 'c.md', '--beside', 'terminal']);
      const id = split.stdout.split(' ')[0];
      const moved = await run(['show', 'p1', '--beside', 'p2']);
      const alone = await run(['show', 'p1', '--alone']);
      assert.deepEqual([split.code, moved.code, alone.code], [0, 0, 0], split.stderr + moved.stderr + alone.stderr);
      assert.deepEqual(seen, [`${panes} c.md`, `${panes}/${id}/show beside terminal`, `${panes}/p1/show beside p2`, `${panes}/p1/show alone`]);
      assert.match(split.stderr, /^warning: not split\..*Toggle terminal style/);
      assert.equal(moved.stderr, '');
      const bad = await Promise.all([run(['show', 'p1', '--beside']), run(['add', 'c.md', '--beside']), run(['show', 'p1', '--beside', 'p2', '--alone'])]);
      assert.deepEqual(bad.map((r) => r.code), [1, 1, 1]);
      assert.equal(seen.length, 4);
    } finally {
      srv.close();
    }
  });

  it('addon verbs call the add-on routes, with the session or the global scope', async () => {
    const seen = [];
    const global = { id: 'a1', url: 'http://localhost:4200/{sessionId}', run: 'node server.js', title: 'Notes', place: 'rail' };
    const own = { id: 'a2', url: 'http://localhost:4100/?cwd={cwd}&r=kanban', title: 'Changes', place: 'rail', settings: [{ key: 'repo', type: 'text', label: 'Repository' }, { key: 'dir', type: 'folder', label: 'Folder', required: true }], values: { repo: { value: 'kanban', from: 'project', by: 'user' }, dir: { value: '', from: null } }, needs: ['dir'] };
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        seen.push(`${req.method} ${req.url} ${raw}`.trim());
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
        if (req.url.startsWith('/api/addons/conflicts')) return res.end('{"a1":"Review uses port 4200"}');
        if (req.method === 'POST') return res.end(JSON.stringify({ addon: own, added: true }));
        if (req.method === 'DELETE') return res.end(JSON.stringify({ addon: own, scope: 'abcdef12-full' }));
        res.end(JSON.stringify({ global: [global], session: [own] }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const cliEnv = { CLAUDE_CONFIG_DIR: tempConfigDir(), PORT: String(srv.address().port) };
      const run = (args, from = '') => runCli(['addon', ...args, '--session', 'abcdef'], { ...cliEnv, CLAUDE_CODE_SESSION_ID: from, PREVIEW_SESSION: '' });
      const add = await run(['add', 'http://localhost:4100/?cwd={cwd}', '--title', 'Changes', '--set', 'repo=cck']);
      assert.equal(add.code, 0, add.stderr);
      assert.match(add.stdout, /^a2 {2}Changes \(this session\)/);
      const glob = await run(['add', 'http://localhost:4200/{sessionId}', '--global']);
      assert.equal(glob.code, 0, glob.stderr);
      assert.equal((await run(['add', 'http://localhost:4200/{sessionId}', '--global', '--from-sessions'])).code, 0);
      assert.equal((await run(['add', 'http://localhost:4200/{sessionId}', '--from-sessions'])).code, 1);
      const list = await run(['list']);
      assert.match(list.stdout, /a1 +global +rail +Notes +http:\/\/localhost:4200\/\{sessionId\}/);
      assert.match(list.stdout, /Port conflict: Review uses port 4200/);
      assert.match(list.stdout, /a2 +session +rail +Changes .*\n.*repo=kanban/);
      assert.equal((await run(['set', 'a2', 'repo=hub'])).code, 0);
      assert.equal((await run(['set', 'a2', 'repo=all', 'dir=', '--global', '--force'], 'abcdef12-full')).code, 0);
      assert.equal((await run(['rm', 'a2'])).code, 0);
      assert.equal((await run(['set', 'a2', 'bad'])).code, 1);
      assert.deepEqual(seen.filter((s) => !s.includes('/resolve')), [
        'POST /api/addons {"scope":"abcdef12-full","url":"http://localhost:4100/?cwd={cwd}","title":"Changes","set":{"repo":"cck"},"by":"user"}',
        'POST /api/addons {"scope":"global","url":"http://localhost:4200/{sessionId}","title":""}',
        'POST /api/addons {"scope":"global","url":"http://localhost:4200/{sessionId}","title":"","fromSessions":true}',
        'GET /api/addons?session=abcdef12-full',
        'GET /api/addons/conflicts?ids=a1',
        'PUT /api/addons/a2/settings {"session":"abcdef12-full","scope":"session","values":{"repo":"hub"},"by":"user"}',
        'PUT /api/addons/a2/settings {"session":"abcdef12-full","scope":"global","values":{"repo":"all","dir":""},"by":"agent","force":true}',
        'DELETE /api/addons/a2?session=abcdef12-full',
      ]);
    } finally {
      srv.close();
    }
  });

  it('addon add, list and rm take a project, and an old board is not asked to add', async () => {
    const seen = [];
    let old = false;
    const item = { id: 'a3', key: 'docs', url: 'http://localhost:4300/', title: 'Docs', place: 'rail' };
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
        if (req.method !== 'GET') seen.push([req.method, req.url, raw && JSON.parse(raw).scope]);
        if (req.method === 'POST') return res.end(JSON.stringify({ addon: item, added: true, project: 'C:/app' }));
        if (req.method === 'DELETE') return res.end(JSON.stringify({ addon: item, scope: 'project', project: 'C:/app' }));
        res.end(JSON.stringify({ global: [], ...(!old && { project: [item], projectPath: 'C:/app' }), session: [] }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const dir = tempConfigDir();
      const run = (args) => runCli(['addon', ...args], { CLAUDE_CONFIG_DIR: dir, PORT: String(srv.address().port), CLAUDE_CODE_SESSION_ID: 'abcdef' });
      const add = await run(['add', '--project', 'http://localhost:4300/']);
      assert.equal(add.stdout.trim(), 'a3  Docs (every session of the project)\nProject: C:/app', add.stderr);
      assert.equal((await run(['add', 'http://localhost:4300/', '--project', dir, '--from-sessions'])).code, 0);
      const real = path.resolve(dir);
      assert.match((await run(['list'])).stdout, /a3 +project +rail +Docs[\s\S]*Project: C:\/app/);
      assert.match((await run(['rm', '--key', 'docs', '--project', dir])).stdout, /^Removed add-on a3 from every session of the project C:\/app/);
      assert.deepEqual(seen, [
        ['POST', '/api/addons', { projectOf: 'abcdef12-full' }],
        ['POST', '/api/addons', { project: real }],
        ['DELETE', `/api/addons/a3?${new URLSearchParams({ project: real })}`, ''],
      ]);
      assert.equal((await run(['add', 'http://localhost:4300/', '--global', '--project'])).code, 1);
      old = true;
      const refused = await run(['add', 'http://localhost:4300/', '--project']);
      assert.deepEqual([refused.code, /Restart it/.test(refused.stderr), seen.length], [1, true, 3]);
    } finally {
      srv.close();
    }
  });

  describe('card and addon commands', () => {
    const T1 = 'dddddddd-0000-0000-0000-000000000001';
    const S1 = 'abcdef12-full';
    const S2 = 'bbbbbbbb-0000-4000-8000-000000000002';
    const ROOT = { key: 'root', type: 'text', label: 'Notes', required: true };
    const POSTS = [
      { id: 'x1', title: 'Plan', key: 'plan', kind: 'markdown', file: null, claim: '/s/x1.md' },
      { id: 'x2', title: 'Chart', key: null, kind: 'html', file: '/w/chart.html', claim: null },
    ];

    const ALL = (o) => [...o.addons.global, ...o.addons.session];

    async function board(over = {}) {
      const o = { terminals: [{ id: S1, terminalId: T1, mode: 'auto', name: 'mine' }], posts: POSTS, view: { status: 'shown', docked: true }, addons: { global: [{ id: 'a1', title: 'Changes', url: 'http://localhost:1/' }], session: [{ id: 'a2', title: 'Changed files', url: 'http://localhost:2/' }] }, ...over };
      const sent = [];
      const srv = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          const json = (v) => res.end(JSON.stringify(v));
          if (req.method !== 'GET') sent.push([req.method, req.url, raw && JSON.parse(raw), req.headers['x-terminal-token']]);
          if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); }
          if (req.method === 'PUT') return json({ addon: { ...ALL(o).find((a) => req.url.includes(`/${a.id}/`)), place: 'pane' }, scope: 'global' });
          if (req.url.startsWith('/api/panes/') && req.method === 'POST') return json({ success: true, tabs: 1 });
          if (req.method === 'POST') return json(o.view);
          if (req.url.startsWith('/api/session/resolve')) return json({ id: S1 });
          if (req.url.startsWith('/api/sessions?')) return json([{ id: S2, customTitle: 'other work' }, { id: S1, cwd: 'C:/work' }]);
          if (req.url === '/api/terminals?show=1') return json({ sessions: o.terminals });
          if (req.url.endsWith('/show')) return json({ sessionId: S1, posts: o.posts });
          if (req.url.startsWith('/api/addons')) return json(o.addons);
          if (req.url.endsWith('/row')) return json({ order: ['board', ...[...o.addons.global, ...o.addons.session].filter((a) => a.place === 'pane').map((a) => a.id), ...(o.panes ?? []).map((p) => p.id)], groups: [], splits: [] });
          return json({ panes: o.panes ?? [] });
        });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const { port } = srv.address();
      const dir = tempConfigDir({ port, pid: process.pid }, 'tok');
      const run = (args, env = {}) => runCli(args, { CLAUDE_CONFIG_DIR: dir, PORT: String(port), CCK_TERMINAL_ID: T1, ...env });
      return { run, sent, dir, close: () => srv.close() };
    }

    it('acts on its own terminal by default, with the terminal token', async () => {
      const b = await board();
      try {
        assert.match((await b.run(['card', 'list'])).stdout, /^# +TITLE +KEY +FILE\n1 +Plan +plan +\/s\/x1\.md\n2 +Chart +- +\/w\/chart\.html\n$/);
        assert.equal((await b.run(['card', 'show', 'plan', '--dock'])).stdout, 'Showing card 1 of 2 "Plan" (plan), docked\n');
        await b.run(['card', 'show', '2', '--float']);
        await b.run(['card', 'show']);
        assert.equal((await b.run(['card', 'hide'])).stdout, 'Card view closed. 2 cards stay.\n');
        assert.equal((await b.run(['addon', 'show', 'a1'])).stdout, 'Showing add-on a1 "Changes"\n');
        assert.equal((await b.run(['addon', 'show', 'FILES'])).code, 0);
        assert.equal((await b.run(['addon', 'hide'])).code, 0);
        const card = (rest) => ({ item: 'card', ...rest });
        assert.deepEqual(b.sent.map((s) => s[2]), [
          card({ action: 'show', id: 'x1', place: 'dock' }), card({ action: 'show', id: 'x2', place: 'float' }), card({ action: 'show' }), card({ action: 'hide' }),
          { item: 'addon', action: 'show', id: 'a1' }, { item: 'addon', action: 'show', id: 'a2' }, { item: 'addon', action: 'hide' },
        ]);
        assert.ok(b.sent.every(([m, url, , token]) => m === 'POST' && url === `/api/terminals/${T1}/dock` && token === 'tok'));
      } finally {
        b.close();
      }
    });

    it('lists the add-ons of every session with the command that adds each, and no value', async () => {
      const b = await board();
      try {
        const tool = path.join(b.dir, 'tool');
        const files = { id: 'a1', url: 'http://localhost:4100/?root={root}', title: 'Files', place: 'pane', settings: [ROOT], key: 'files', run: 'node server.js', cwd: tool };
        const daily = { id: 'a2', url: 'http://localhost:4200/{sessionId}', title: 'Daily' };
        fs.mkdirSync(tool);
        fs.writeFileSync(path.join(tool, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'files', url: files.url, settings: [ROOT], run: files.run, place: 'rail' }));
        fs.writeFileSync(path.join(b.dir, '.cck', 'addons.json'), JSON.stringify({ version: 1, nextId: 3, global: [daily], sessions: { [S2]: { addons: [files], updatedAt: Date.now() } } }));
        fs.writeFileSync(path.join(b.dir, '.cck', 'addon-settings.json'), JSON.stringify({ version: 1, sessions: { [S2]: { updatedAt: Date.now(), values: { files: { root: { value: 'C:/other-project', by: 'user' } } } } } }));
        const env = { CLAUDE_CODE_SESSION_ID: S1, PREVIEW_SESSION: '' };
        const add = `claude-code-kanban addon add --manifest '${tool}' --set 'root=<value>'`;
        const [text, json, named] = await Promise.all([b.run(['addon', 'list', '--all'], env), b.run(['addon', 'list', '--all', '--json'], env), b.run(['addon', 'list', '--all', '--session', S1], { ...env, CLAUDE_CODE_SESSION_ID: '' })]);
        assert.equal(text.stdout, `TITLE  PLACE  NEEDS  USED IN\nDaily  rail   -      every session\n  Already in this session as a2.\nFiles  pane   root   other work\n  ${add}\n`, text.stderr);
        assert.ok(named.stdout.includes(`${add} --session '${S1}'\n`), named.stdout);
        assert.deepEqual(JSON.parse(json.stdout).addons, [
          { title: 'Daily', places: ['rail'], global: true, projects: [], sessions: [], needs: [], here: 'a2', add: null },
          { title: 'Files', places: ['pane'], global: false, projects: [], sessions: [{ id: S2, name: 'other work' }], needs: ['root'], here: null, add },
        ]);
        assert.deepEqual(b.sent, []);
      } finally {
        b.close();
      }
    });

    it('lists a manifest add-on that has no run with its --manifest command, and with its URL when the folder is gone', async () => {
      const b = await board();
      try {
        const tool = path.join(b.dir, 'tool');
        fs.mkdirSync(tool);
        fs.writeFileSync(path.join(tool, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'notes', title: 'Notes', url: 'http://localhost:4300/', place: 'pane' }));
        const env = { CLAUDE_CODE_SESSION_ID: S1, PREVIEW_SESSION: '' };
        const add = await b.run(['addon', 'add', '--manifest', tool, '--global', '--offline'], env);
        assert.equal(add.code, 0, add.stderr);
        const file = path.join(b.dir, '.cck', 'addons.json');
        const { global: [entry] } = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ version: 1, nextId: 3, global: [], sessions: { [S2]: { addons: [entry], updatedAt: Date.now() } } }));
        assert.ok((await b.run(['addon', 'list', '--all'], env)).stdout.includes(`addon add --manifest '${tool}'\n`));
        fs.rmSync(path.join(tool, 'addon.json'));
        assert.match((await b.run(['addon', 'list', '--all'], env)).stdout, /addon add 'http:\/\/localhost:4300\/' --title 'Notes'\n/);
      } finally {
        b.close();
      }
    });

    it('says when the printed command would replace an add-on of this session', async () => {
      const b = await board();
      try {
        const files = { id: 'a1', url: 'http://localhost:4100/?token=SECRET', title: 'Files', run: 'node server.js' };
        const session = (addon) => ({ addons: [addon], updatedAt: Date.now() });
        fs.writeFileSync(path.join(b.dir, '.cck', 'addons.json'), JSON.stringify({ version: 1, nextId: 3, global: [], sessions: { [S2]: session(files), [S1]: session({ ...files, id: 'a2', run: 'node mine.js' }) } }));
        const { stdout, stderr } = await b.run(['addon', 'list', '--all'], { CLAUDE_CODE_SESSION_ID: S1, PREVIEW_SESSION: '' });
        assert.match(stdout, /addon add 'http:\/\/localhost:4100\/\?token=<value>' .*\n {2}This command would replace a2, which this session already has\.\n/, stderr);
        assert.doesNotMatch(stdout, /SECRET/);
      } finally {
        b.close();
      }
    });

    it('prints the agent text of an add-on, with the values of this session only', async () => {
      const agent = 'Write {root}/{sessionId}.json for {cwd}, as {id}.';
      const url = 'http://localhost:4100/?root={root}';
      const files = { id: 'a1', url, key: 'files', title: 'Files', settings: [ROOT], agent };
      const shown = { ...files, url: 'http://localhost:4100/?root=C%3A%2Fset', values: { root: { value: 'C:/set', from: 'session', by: 'user' } } };
      const b = await board({ addons: { global: [{ id: 'a3', title: 'Plain', url: 'http://localhost:1/' }], session: [shown] } });
      try {
        fs.writeFileSync(path.join(b.dir, '.cck', 'addons.json'), JSON.stringify({ version: 1, nextId: 2, global: [], sessions: { [S2]: { addons: [files], updatedAt: Date.now() } } }));
        fs.writeFileSync(path.join(b.dir, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'files', url, settings: [ROOT], agent }));
        const env = { CLAUDE_CODE_SESSION_ID: S1, PREVIEW_SESSION: '' };
        const [list, json, all] = await Promise.all([b.run(['addon', 'list'], env), b.run(['addon', 'list', '--json'], env), b.run(['addon', 'list', '--all'], env)]);
        assert.match(list.stdout, /Plain .*\na1 .*\n {2}Settings: root=C:\/set \(this session, set by the user\)\n {2}For the agent: Write C:\/set\/abcdef12-full\.json for C:\/work, as \{id\}\.\n$/);
        assert.equal(JSON.parse(json.stdout).session[0].agent, 'Write C:/set/abcdef12-full.json for C:/work, as {id}.');
        assert.match(all.stdout, /For the agent: Write \{root\}\/abcdef12-full\.json for C:\/work, as \{id\}\.\n$/);
        assert.doesNotMatch(all.stdout, /C:\/mine/);
        await b.run(['addon', 'add', '--manifest', b.dir, '--set', 'root=C:/mine'], env);
        assert.equal(b.sent.at(-1)[2].agent, agent);
      } finally {
        b.close();
      }
    });

    describe('an add-on in a tab', () => {
      const tab = { id: 'a8', title: 'Changes', url: 'http://localhost:4117/?cwd={cwd}', place: 'pane' };
      const named = { id: 'p3', kind: 'markdown', title: 'a16 notes', target: '/w/a16.md' };
      const open = () => board({ addons: { global: [tab], session: [{ id: 'a16', title: 'Files', url: 'http://localhost:2/', place: 'pane' }] }, panes: [named], terminals: [] });
      const ENV = { CCK_TERMINAL_ID: '', CLAUDE_CODE_SESSION_ID: S1 };

      it('moves, lists and shows, with no terminal', async () => {
        const b = await open();
        const run = (...args) => b.run(args, ENV);
        try {
          const [move, list, panes] = await Promise.all([run('addon', 'move', 'a8', '--place', 'pane'), run('addon', 'list'), run('pane', 'list')]);
          assert.equal(move.stdout, 'a8 "Changes" is now a tab in every session. To show it: claude-code-kanban pane show a8\n', move.stderr);
          assert.match(list.stdout, /a8 +global +pane +Changes/);
          assert.match(panes.stdout, /a8 +add-on +Changes +http:\/\/localhost:4117\/ *\na16 +add-on +Files .*\np3 +markdown +a16 notes/);
          assert.deepEqual(b.sent.map((s) => s.slice(0, 3)), [['PUT', '/api/addons/a8/place', { session: S1, place: 'pane' }]]);
          b.sent.length = 0;
          for (const args of [['pane', 'show', 'Changes'], ['pane', 'show', 'a16'], ['pane', 'show', 'a16 notes'], ['addon', 'show', 'changes']]) {
            const r = await run(...args);
            assert.equal(r.code, 0, r.stderr);
          }
          assert.deepEqual(b.sent.map((s) => s[1].split('/').at(-2)), ['a8', 'a16', 'p3', 'a8']);
        } finally {
          b.close();
        }
      });

      it('refuses what a tab cannot do, and says what does it', async () => {
        const b = await open();
        const run = (...args) => b.run(args, ENV);
        try {
          const all = await Promise.all([run('pane', 'rm', 'a16'), run('pane', 'rename', 'a16', 'X'), run('addon', 'hide', 'a8'), run('addon', 'move', 'a8', '--place', 'dock'), run('addon', 'move', 'a8')]);
          assert.deepEqual(all.map((r) => r.code), [1, 1, 1, 1, 1]);
          assert.match(all[0].stderr, /^a16 is an add-on\. Remove it with: claude-code-kanban addon rm a16/);
          assert.equal(all[1].stderr.trim(), "a16 is an add-on. Its tab keeps the add-on's title.");
          assert.match(all[2].stderr, /pane show board/);
          assert.match(all[3].stderr, /rail or pane/);
          assert.deepEqual(b.sent, []);
        } finally {
          b.close();
        }
      });
    });

    it('rm finds every card first, and names what a wrong one has', async () => {
      const b = await board();
      try {
        const bad = await b.run(['card', 'rm', '1', '9']);
        assert.equal(bad.code, 1);
        assert.match(bad.stderr, /No show card "9".*It has: 1 plan, 2 "Chart"/);
        assert.deepEqual(b.sent, []);
        assert.equal((await b.run(['card', 'rm', '1', 'plan', '2'])).code, 0);
        assert.deepEqual(b.sent.map((s) => s[1].split('/').at(-1)), ['x1', 'x2']);
        assert.equal((await b.run(['card', 'rm', '--all'])).stdout, 'Removed 2 cards\n');
        assert.equal(b.sent.at(-1)[1], `/api/terminals/${T1}/show`);
        const refused = await Promise.all([['rm'], ['rm', '1', '--all'], ['show', '1', '2'], ['show', '--dock', '--float'], ['hide', '1'], ['show', '--session']].map((a) => b.run(['card', ...a])));
        assert.deepEqual(refused.map((r) => r.code), [1, 1, 1, 1, 1, 1]);
        assert.equal(b.sent.length, 3);
      } finally {
        b.close();
      }
    });

    it('says when the user does not see it, and when no page took it', async () => {
      const saved = await board({ view: { status: 'saved', docked: true } });
      const none = await board({ view: { status: 'no_page' } });
      try {
        const [show, page, hide] = await Promise.all([saved.run(['card', 'show', '1']), none.run(['card', 'show']), none.run(['card', 'hide'])]);
        assert.match(show.stdout, /^Saved: card 1 of 2 "Plan" \(plan\) opens, docked, when the user goes to the terminal of session abcdef12\..*screen/);
        for (const r of [page, hide]) assert.deepEqual([r.code, r.stdout, r.stderr], [1, '', 'note: no board page is open, so nothing changed\n']);
      } finally {
        saved.close();
        none.close();
      }
    });

    it('--session needs exactly one running terminal of the session', async () => {
      const none = await board({ terminals: [{ id: S1, terminalId: 'z', mode: 'shell' }] });
      const two = await board({ terminals: [{ id: S1, terminalId: T1, name: 'one' }, { id: 'other', terminalId: 'z', name: 'two', showSession: S1 }] });
      const one = await board();
      try {
        const own = { CCK_TERMINAL_ID: '' };
        const run = (b) => b.run(['card', 'show', '--session', 'abc'], own);
        const [a, c, d, outside] = [await run(none), await run(two), await run(one), await one.run(['card', 'list'], own)];
        assert.deepEqual([a.code, c.code, d.code, outside.code], [1, 1, 0, 1]);
        assert.match(a.stderr, /no running terminal on this board.*`pane add`/);
        assert.match(c.stderr, /in 2 terminals.*\n {2}abcdef12-full {2}one\n {2}other {2}two/);
        assert.match(outside.stderr, /--session <id>.*`pane add`/);
      } finally {
        for (const b of [none, two, one]) b.close();
      }
    });

    it('opens and closes an add-on on the rail of a session with no terminal', async () => {
      const b = await board({ terminals: [] });
      const saved = await board({ terminals: [], view: { status: 'saved' } });
      const calling = { CCK_TERMINAL_ID: '', CLAUDE_CODE_SESSION_ID: S1, PREVIEW_SESSION: '' };
      const outside = { ...calling, CLAUDE_CODE_SESSION_ID: '' };
      try {
        assert.equal((await b.run(['addon', 'show', 'a1'], calling)).stdout, 'Showing add-on a1 "Changes"\n');
        assert.equal((await b.run(['addon', 'hide', '--session', 'abc'], outside)).code, 0);
        assert.deepEqual(b.sent.map((s) => s[1]), Array(2).fill(`/api/sessions/${S1}/dock`));
        assert.match((await b.run(['addon', 'hide'], outside)).stderr, /Pass --session <id>/);
        assert.match((await saved.run(['addon', 'show', 'a1'], calling)).stdout, /^Saved: add-on a1 "Changes" opens when the user sees the rail of session abcdef12\./);
      } finally {
        b.close();
        saved.close();
      }
    });

    it('addon show lists several matches, and what the session has when none match', async () => {
      const b = await board();
      try {
        const [several, none] = await Promise.all([b.run(['addon', 'show', 'chang']), b.run(['addon', 'show', 'nope'])]);
        assert.deepEqual([several.code, none.code], [1, 1]);
        assert.match(several.stderr, /matches 2 add-ons; use an id:\n {2}a1 {2}Changes .*\n {2}a2 {2}Changed files /);
        assert.match(none.stderr, /No add-on matches "nope" in session abcdef12\. It has: a1 Changes, a2 Changed files/);
        assert.deepEqual(b.sent, []);
      } finally {
        b.close();
      }
    });
  });

  it('addon add --run on a session sends run and cwd with the terminal token, and --manifest --session makes a session entry', async () => {
    const seen = [];
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.startsWith('/api/session/resolve')) return res.end('{"id":"abcdef12-full"}');
        seen.push({ body: JSON.parse(raw), token: req.headers['x-terminal-token'] });
        res.end(JSON.stringify({ addon: { id: 'a3', title: 'Daily', ...JSON.parse(raw) }, added: true }));
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const configDir = tempConfigDir();
      const port = srv.address().port;
      fs.mkdirSync(path.join(configDir, '.cck', 'terminal-tokens'), { recursive: true });
      fs.writeFileSync(path.join(configDir, '.cck', 'terminal-tokens', `${port}.json`), JSON.stringify({ pid: process.pid, token: 'tok' }));
      const cliEnv = { CLAUDE_CONFIG_DIR: configDir, PORT: String(port) };
      const cwd = os.tmpdir();
      const add = await runCli(['addon', 'add', 'http://localhost:4180/?session={sessionId}', '--title', 'Daily', '--run', 'node server.js', '--cwd', cwd, '--session', 'abcdef'], cliEnv);
      assert.equal(add.code, 0, add.stderr);
      assert.match(add.stdout, /\(this session\)/);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
      fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ manifest: 1, kind: 'addon', id: 'daily', title: 'Daily', url: 'http://localhost:4180/', run: 'node server.js', place: 'pane' }));
      const man = await runCli(['addon', 'add', '--manifest', dir, '--session', 'abcdef', '--place', 'rail'], cliEnv);
      assert.equal(man.code, 0, man.stderr);
      const fromEnv = await runCli(['addon', 'add', '--manifest', dir], { ...cliEnv, CLAUDE_CODE_SESSION_ID: 'abcdef' });
      assert.equal(fromEnv.code, 0, fromEnv.stderr);
      assert.match(fromEnv.stdout, /\(this session\)/);
      const offline = await runCli(['addon', 'add', '--manifest', dir, '--session', 'abcdef', '--offline'], cliEnv);
      assert.equal(offline.code, 1);
      assert.deepEqual(seen, [
        { token: 'tok', body: { scope: 'abcdef12-full', url: 'http://localhost:4180/?session={sessionId}', title: 'Daily', run: 'node server.js', cwd: path.resolve(cwd) } },
        { token: 'tok', body: { scope: 'abcdef12-full', key: 'daily', url: 'http://localhost:4180/', title: 'Daily', run: 'node server.js', cwd: path.resolve(dir), place: 'rail', defaultPlace: 'pane', refresh: true } },
        { token: 'tok', body: { scope: 'abcdef12-full', key: 'daily', url: 'http://localhost:4180/', title: 'Daily', run: 'node server.js', cwd: path.resolve(dir), defaultPlace: 'pane', refresh: true } },
      ]);
    } finally {
      srv.close();
    }
  });

  it('addon add --manifest --offline writes the global entry from addon.json with no board, and a repeat updates it', async () => {
    const configDir = tempConfigDir();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await new Promise((r) => probe.once('listening', r));
    const { port } = probe.address();
    await new Promise((r) => probe.close(r));
    const manifest = { manifest: 1, kind: 'addon', id: 'git-changes', title: 'Changes', icon: '±', url: `http://localhost:${port}/?cwd={cwd}`, run: 'node server.js' };
    fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify(manifest));
    const cliEnv = { CLAUDE_CONFIG_DIR: configDir, PORT: '1' };
    const first = await runCli(['addon', 'add', '--manifest', dir, '--global', '--offline'], cliEnv);
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, /^a1 {2}Changes \(every session\)/);
    fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ ...manifest, url: 'http://localhost:4118/?cwd={cwd}' }));
    assert.equal((await runCli(['addon', 'add', '--manifest', dir, '--global', '--offline'], cliEnv)).code, 0);
    const file = JSON.parse(fs.readFileSync(path.join(configDir, '.cck', 'addons.json'), 'utf8'));
    assert.deepEqual(
      file.global.map(({ addedAt, ...e }) => e),
      [{ id: 'a1', key: 'git-changes', url: 'http://localhost:4118/?cwd={cwd}', title: 'Changes', icon: '±', run: 'node server.js', cwd: path.resolve(dir), port, place: 'rail' }],
    );
    const url = await runCli(['addon', 'add', 'http://localhost:1/', '--manifest', dir], cliEnv);
    assert.equal(url.code, 1);
    fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ id: 'x' }));
    const bad = await runCli(['addon', 'add', '--manifest', dir, '--global', '--offline'], cliEnv);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /not an add-on manifest/);
    const rm = await runCli(['addon', 'rm', '--key', 'git-changes', '--offline'], cliEnv);
    assert.equal(rm.code, 0, rm.stderr);
    assert.match(rm.stdout, /Removed add-on a1 from every session/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configDir, '.cck', 'addons.json'), 'utf8')).global, []);
    const again = await runCli(['addon', 'rm', '--key', 'git-changes', '--offline'], cliEnv);
    assert.equal(again.code, 0);
    assert.match(again.stdout, /No add-on has the key git-changes/);
  });

  it('addon add --manifest sends the text of an SVG icon, names the file in the JSON, and says why a bad one does not show', async () => {
    const configDir = tempConfigDir();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
    fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'review', title: 'Review', icon: 'icon.svg', url: 'http://localhost:4171/' }));
    const draw = (x) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M${x} 1h2"/></svg>`;
    const add = (...more) => runCli(['addon', 'add', '--manifest', dir, '--global', '--offline', ...more], { CLAUDE_CONFIG_DIR: configDir, PORT: '1' });
    const saved = () => JSON.parse(fs.readFileSync(path.join(configDir, '.cck', 'addons.json'), 'utf8')).global[0];
    const missing = await add();
    assert.equal(missing.code, 0, missing.stderr);
    assert.match(missing.stdout, /^Icon not used: icon\.svg is missing\. The first letter of the title shows\.$/m);
    assert.deepEqual([saved().icon, saved().iconSvg], [undefined, undefined]);
    for (const x of [1, 2]) {
      fs.writeFileSync(path.join(dir, 'icon.svg'), draw(x));
      const json = JSON.parse((await add('--json')).stdout);
      assert.deepEqual([json.icon, json.iconSvg], ['icon.svg', undefined]);
      assert.deepEqual([saved().icon, saved().iconSvg, saved().iconFile], [undefined, draw(x), 'icon.svg'], 'an update takes the new drawing');
    }
    assert.equal(JSON.parse((await add('--icon', 'R', '--json')).stdout).icon, 'R');
  });

  it('addon add --manifest --offline updates every place, and --existing adds nothing and keeps a title given by hand', async () => {
    const configDir = tempConfigDir();
    const cck = path.join(configDir, '.cck');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
    const manifest = (fields) => fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'review', title: 'Review', url: 'http://localhost:4171/', run: 'node server.js', ...fields }));
    const add = (...more) => runCli(['addon', 'add', '--manifest', dir, '--global', '--offline', ...more], { CLAUDE_CONFIG_DIR: configDir, PORT: '1' });
    const entry = (id, more) => ({ id, key: 'review', title: 'Old', url: 'http://localhost:4171/', cwd: dir, run: 'node server.js', place: 'rail', addedAt: 1, ...more });
    const read = (name) => JSON.parse(fs.readFileSync(path.join(cck, name), 'utf8'));
    const titles = () => [...read('addons.json').global, ...Object.values(read('addons.json').sessions).flatMap((s) => s.addons), ...read('addon-projects.json').projects.flatMap((p) => p.addons)].map((a) => a.title);
    fs.mkdirSync(cck, { recursive: true });
    fs.writeFileSync(path.join(cck, 'addons.json'), JSON.stringify({ nextId: 5, global: [], sessions: { s1: { addons: [entry('a1')], updatedAt: Date.now() }, s2: { addons: [entry('a2', { title: 'Mine', own: ['title'] })], updatedAt: Date.now() } } }));
    fs.writeFileSync(path.join(cck, 'addon-projects.json'), JSON.stringify({ projects: [{ path: dir, addons: [entry('a3')] }] }));

    manifest({});
    const first = await add('--existing');
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.stdout, 'Updated review in 2 places.\n');
    assert.deepEqual(titles(), ['Review', 'Mine', 'Review']);
    manifest({ url: 'http://localhost:4171/?r={repo}' });
    const lacking = await add('--existing');
    assert.equal(lacking.code, 0);
    assert.match(lacking.stdout, /^Not updated: review: \{repo\} in the url is not in the "settings"/m);
    const flag = await add('--existing', '--title', 'X');
    assert.equal(flag.code, 1);
    assert.match(flag.stderr, /takes no --title/);
    manifest({ title: 'Third' });
    assert.equal((await add('--title', 'By hand', '--from-sessions')).code, 0);
    assert.deepEqual(titles(), ['By hand']);
    manifest({ title: 'Fourth' });
    await add('--existing');
    await add();
    assert.deepEqual(titles(), ['By hand']);
  });

  it('addon add --manifest --offline takes a new entry to the place of the manifest, and a repeat keeps a move', async () => {
    const configDir = tempConfigDir();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cck-addon-'));
    const manifest = (place) => fs.writeFileSync(path.join(dir, 'addon.json'), JSON.stringify({ kind: 'addon', id: 'review', url: 'http://localhost:4171/', place }));
    const add = (...more) => runCli(['addon', 'add', '--manifest', dir, '--global', '--offline', ...more], { CLAUDE_CONFIG_DIR: configDir, PORT: '1' });
    const placeAfter = async (...more) => {
      const { code, stderr } = await add(...more);
      assert.equal(code, 0, stderr);
      return JSON.parse(fs.readFileSync(path.join(configDir, '.cck', 'addons.json'), 'utf8')).global[0].place;
    };
    manifest('pane');
    assert.equal(await placeAfter(), 'pane');
    assert.equal(await placeAfter('--place', 'rail'), 'rail');
    assert.equal(await placeAfter(), 'rail');
    manifest('dock');
    const bad = await add();
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /place must be rail or pane/);
  });

  it('addon rm --key --offline removes the key from every scope, a session entry included', async () => {
    const configDir = tempConfigDir();
    const sid = 'abcdef12-full';
    const entry = (id) => ({ id, key: 'daily', url: 'http://localhost:4180/', title: 'Daily', addedAt: 1 });
    fs.mkdirSync(path.join(configDir, '.cck'), { recursive: true });
    fs.writeFileSync(path.join(configDir, '.cck', 'addons.json'), JSON.stringify({
      version: 1, nextId: 3, global: [entry('a1')],
      sessions: { [sid]: { addons: [entry('a2')], updatedAt: Date.now(), order: [] } },
    }));
    const rm = await runCli(['addon', 'rm', '--key', 'daily', '--offline'], { CLAUDE_CONFIG_DIR: configDir, PORT: '1' });
    assert.equal(rm.code, 0, rm.stderr);
    assert.match(rm.stdout, /Removed add-on a1 from every session/);
    assert.match(rm.stdout, /Removed add-on a2 from session abcdef12/);
    const file = JSON.parse(fs.readFileSync(path.join(configDir, '.cck', 'addons.json'), 'utf8'));
    assert.deepEqual(file.global, []);
    assert.deepEqual(file.sessions[sid]?.addons ?? [], []);
  });

  it('pane rm takes an id, a title, a file name or a part of one, and refuses a word that matches several', async () => {
    const removed = [];
    const panes = [
      { id: 'p1', kind: 'markdown', title: 'Release plan', target: '/work/notes/plan.md' },
      { id: 'p2', kind: 'markdown', title: 'Notes', target: '/work/notes/notes.md' },
      { id: 'p3', kind: 'url', title: 'Old notes', target: 'https://x.test/plan' },
    ];
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'DELETE') removed.push(req.url.split('/').pop());
      res.end(JSON.stringify(req.url.startsWith('/api/session/resolve') ? { id: 'abcdef12-full' } : { rev: 1, panes }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const env = { CCK_URL: `http://127.0.0.1:${srv.address().port}` };
      const rm = (word) => runCli(['pane', 'rm', word, '--session', 'abcdef12'], env);
      for (const word of ['p1', 'notes', 'PLAN.md', 'release', 'https://x.test/plan']) assert.equal((await rm(word)).code, 0, word);
      assert.deepEqual(removed, ['p1', 'p2', 'p1', 'p1', 'p3']);
      const several = await rm('ote');
      assert.equal(several.code, 1);
      assert.match(several.stderr, /matches 2 panes; use an id:\n {2}p2 {2}Notes/);
      const none = await rm('zzz');
      assert.equal(none.code, 1);
      assert.match(none.stderr, /No pane matches "zzz" in session abcdef12\. It has: p1 Release plan/);
      assert.equal(removed.length, 5);
    } finally {
      srv.close();
    }
  });
});
