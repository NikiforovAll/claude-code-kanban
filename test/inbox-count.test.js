const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const inbox = require('../public/inbox');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const settle = () => new Promise((r) => setTimeout(r, 5));

// The page's count code against a fake server whose last replies are `kinds`.
function makePage(kinds) {
  const asked = [];
  const ctx = {
    inbox,
    asked,
    kinds,
    shown: null,
    offScreen: false,
    hold: null,
    dismissedSessionIds: new Map(),
    pinned: new Set(),
    isAnyPinned: (id) => ctx.pinned.has(id),
    snoozed: new Map(),
    inboxSnoozes: () => ctx.snoozed,
    inboxState: (s) => s.state,
    skipOffScreen: () => ctx.offScreen,
    renderInboxCount: (n) => {
      ctx.shown = n;
    },
    getJson: async (_url, fallback, { query }) => {
      const ids = query.ids.split(',');
      asked.push(ids);
      await ctx.hold;
      if (ctx.fail) return fallback;
      return Object.fromEntries(ids.map((id) => [id, { reply: kinds[id] ? { id: `${id}-${kinds[id]}`, kind: kinds[id] } : null }]));
    },
  };
  const line = (name) => new RegExp(`^const ${name} = [\\s\\S]*?;$`, 'm').exec(src)[0];
  vm.runInNewContext(
    ['const INBOX_BATCH = 50; let ibCountList = []; const ibReplies = new Map(); let ibCounting = false; var ibSent = new Map(); const INBOX_SENT_MS = 60000;', line('inInbox'), line('inboxRuleRow')]
      .concat(['setInboxCountList', 'inboxCountRows', 'refreshInboxCount'].map(fn))
      .join('\n'),
    ctx,
  );
  return ctx;
}
const row = (id, state = 'idle', modifiedAt = '1') => ({ id, active: true, state, modifiedAt });

describe('inbox count', () => {
  it('counts the rows the Inbox groups as waiting', async () => {
    const page = makePage({ a: 'ask', b: 'done', c: 'ask', d: 'ask' });
    page.dismissedSessionIds.set('d', 1);
    page.setInboxCountList([row('a'), row('b'), row('c', 'unread'), row('d'), row('p', 'need')]);
    await settle();
    assert.equal(page.shown, 2);
    assert.deepEqual(page.asked, [['a', 'b']]);
  });

  it('asks again only for a session that changed and rests', async () => {
    const page = makePage({ a: 'ask', b: 'done' });
    page.setInboxCountList([row('a'), row('b')]);
    await settle();
    page.setInboxCountList([row('a'), row('b', 'work', '2')]);
    await settle();
    page.setInboxCountList([row('a'), row('b', 'work', '3')]);
    await settle();
    assert.equal(page.asked.length, 1);
    page.kinds.b = 'ask';
    page.setInboxCountList([row('a'), row('b', 'idle', '4')]);
    await settle();
    assert.deepEqual(page.asked.slice(1), [['b']]);
    assert.equal(page.shown, 2);
  });

  it('follows a snooze and a dismiss without a request', async () => {
    const page = makePage({ a: 'ask', b: 'ask' });
    page.setInboxCountList([row('a'), row('b')]);
    await settle();
    page.snoozed.set('a', 'a-ask');
    page.refreshInboxCount();
    assert.equal(page.shown, 1);
    page.dismissedSessionIds.set('b', 1);
    page.refreshInboxCount();
    assert.equal(page.shown, 0);
    page.snoozed.clear();
    page.refreshInboxCount();
    assert.equal(page.shown, 1);
    assert.equal(page.asked.length, 1);
  });

  it('does not count a reply just answered from the Inbox', async () => {
    const page = makePage({ a: 'ask', b: 'ask' });
    page.setInboxCountList([row('a'), row('b')]);
    await settle();
    page.ibSent.set('a', { reply: 'a-ask', at: Date.now() });
    page.refreshInboxCount();
    assert.equal(page.shown, 1);
    page.setInboxCountList([row('a', 'idle', '2'), row('b')]);
    await settle();
    assert.equal(page.shown, 1);
    page.ibSent.get('a').at -= 61000;
    page.setInboxCountList([row('a', 'idle', '2'), row('b')]);
    assert.equal(page.shown, 2);
  });

  it('follows a pin and an unpin', async () => {
    const page = makePage({ a: 'ask', b: 'ask' });
    page.dismissedSessionIds.set('b', 1);
    page.pinned.add('a');
    page.setInboxCountList([{ ...row('a'), active: false }, row('b')]);
    await settle();
    assert.equal(page.shown, 1);
    page.pinned.delete('a');
    page.refreshInboxCount();
    assert.equal(page.shown, 0);
    page.pinned.add('b');
    page.refreshInboxCount();
    await settle();
    assert.equal(page.shown, 1);
  });

  it('runs one request at a time and takes the newest list after it', async () => {
    const page = makePage({ a: 'ask', b: 'ask' });
    let release;
    page.hold = new Promise((r) => {
      release = r;
    });
    page.setInboxCountList([row('a')]);
    page.setInboxCountList([row('a', 'idle', '2'), row('b')]);
    page.setInboxCountList([row('a', 'idle', '3'), row('b')]);
    assert.equal(page.asked.length, 1);
    release();
    await settle();
    assert.deepEqual(page.asked, [['a'], ['a', 'b']]);
    assert.equal(page.shown, 2);
  });

  it('asks in batches, and asks nothing off screen', async () => {
    const page = makePage({});
    const list = Array.from({ length: 120 }, (_, i) => row(`s${i}`));
    page.offScreen = true;
    page.setInboxCountList(list);
    await settle();
    assert.equal(page.asked.length, 0);
    page.offScreen = false;
    page.setInboxCountList(list);
    await settle();
    assert.deepEqual(page.asked.map((ids) => ids.length), [50, 50, 20]);
  });

  it('does not repeat a failed request until the next list', async () => {
    const page = makePage({ a: 'ask' });
    page.fail = true;
    page.setInboxCountList([row('a')]);
    await settle();
    assert.equal(page.asked.length, 1);
    page.fail = false;
    page.setInboxCountList([row('a')]);
    await settle();
    assert.equal(page.shown, 1);
  });
});

describe('inbox rows in the session list', () => {
  it('sends them before the filters, and a fresh lite reply', async (t) => {
    // A Windows watcher under an 8.3 short path crashes the server.
    const run = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cck-inbox-count-')));
    const env = { ...process.env, CCK_TERMINALS_FILE: path.join(run, 'terminals.json') };
    for (const k of ['CCK_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_HUB', 'HUB_URL', 'HUB_APP_SETTINGS', 'PORT']) delete env[k];
    const project = path.join(run, 'projects', 'demo');
    fs.mkdirSync(project, { recursive: true });
    const line = (type, content) => `${JSON.stringify({ type, uuid: `${type}-${content}`.slice(0, 40), cwd: run, timestamp: new Date().toISOString(), message: { role: type, content: [{ type: 'text', text: content }] } })}\n`;
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const file = (id) => path.join(project, `${id}.jsonl`);
    for (const id of ids) fs.writeFileSync(file(id), line('user', 'x'.repeat(1200)) + line('assistant', 'All done.'));

    const child = spawn(process.execPath, [path.join(ROOT, 'server.js'), '--port', '0', '--dir', run], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(async () => {
      const gone = once(child, 'exit');
      child.kill();
      await gone;
      fs.rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const base = await new Promise((resolve, reject) => {
      let out = '';
      const onData = (d) => {
        out += d;
        const m = /http:\/\/localhost:(\d+)/.exec(out);
        if (m) resolve(m[0]);
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', () => reject(new Error(out)));
    });
    const get = async (url) => (await fetch(base + url)).json();

    const body = await get('/api/sessions?filter=active&limit=1&project=/elsewhere&inbox=1');
    assert.deepEqual(body.sessions, []);
    assert.deepEqual(body.inbox.map((s) => s.id).sort(), ids);
    const missing = new Set();
    const ctx = { trustWaiting: new Set(), reportedStatus: new Map(), isFinishState: () => false };
    vm.runInNewContext(['inboxState', 'isWaitingSession', 'isActiveSession', 'sessionBarClass', 'reportedFinish'].map(fn).join('\n'), ctx);
    ctx.inboxState(new Proxy(body.inbox[0], { get: (s, k) => (k in s || missing.add(k), k === 'id' && s.id) }));
    assert.deepEqual([...missing], []);
    assert.ok(body.inbox.every((s) => s.active));
    assert.ok(Array.isArray(await get('/api/sessions?filter=active')));

    const lite = `/api/inbox?lite=1&ids=${ids[0]}`;
    assert.notEqual((await get(lite))[ids[0]].reply.kind, 'ask');
    fs.appendFileSync(file(ids[0]), line('assistant', 'Which one do you want?'));
    const { reply } = (await get(lite))[ids[0]];
    assert.deepEqual(Object.keys(reply), ['id', 'kind']);
    assert.equal(reply.kind, 'ask');
  });
});
