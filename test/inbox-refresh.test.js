const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

// The page's load code against a fake server. Each render records the rows on screen.
function makePage(ids) {
  const el = { classList: { toggle() {} }, setAttribute() {} };
  const ctx = {
    list: ids.map((id) => ({ id })),
    replies: {},
    draws: [],
    asked: [],
    inInbox: () => true,
    inboxChoices: () => new Map(),
    inboxRow: (s) => ({ id: s.id, session: s }),
    formatDate: () => 'just now',
    setInboxCountList: () => {},
    refreshInboxCount: () => {},
    document: { getElementById: () => el },
    el,
    getJson: async (url, fallback, { query }) => {
      ctx.asked.push(url);
      await ctx.hold;
      if (ctx.fail === url) return fallback;
      if (url === '/api/sessions') return ctx.list;
      return Object.fromEntries(query.ids.split(',').map((id) => [id, { reply: ctx.replies[id] ?? null, prompt: null }]));
    },
  };
  ctx.renderInbox = () => {
    ctx.ibShown = ctx.ibRows;
    ctx.draws.push(ctx.ibRows.map((r) => `${r.id}:${r.reply ?? '-'}`).join(' '));
  };
  ctx.renderInboxInPlace = ctx.renderInbox;
  vm.runInNewContext(
    `const INBOX_BATCH = 50; const ibReplies = new Map(); let ibCountList = [];
     var ibRows = null, ibShown = [], ibSelectedId = null, ibPicked = false, ibOpenToken = 1, ibLoading = false, ibLoadedAt = 0, ibLoadError = '';
     ${['refreshInbox', 'runInboxLoad', 'renderInboxAge', 'loadInboxRows', 'keepInboxPlace'].map(fn).join('\n')}`,
    ctx,
  );
  return ctx;
}

describe('inbox refresh', () => {
  it('keeps the old messages on screen until the new ones are there', async () => {
    const page = makePage(['a', 'b']);
    page.replies = { a: 'old' };
    await page.runInboxLoad(1);
    page.replies = { a: 'new' };
    page.draws.length = 0;
    await page.refreshInbox();
    assert.deepEqual(page.draws, ['a:old b:-', 'a:new b:-']);
    assert.match(page.el.textContent, /^Updated/);
  });

  it('hands the selection of a session that is gone to its neighbour', async () => {
    for (const [selected, left, want] of [
      ['b', ['a', 'c'], 'c'],
      ['c', ['a', 'b'], 'b'],
      ['b', ['c', 'b', 'a'], 'b'],
    ]) {
      const page = makePage(['a', 'b', 'c']);
      await page.runInboxLoad(1);
      page.ibSelectedId = selected;
      page.list = left.map((id) => ({ id }));
      await page.refreshInbox();
      assert.equal(page.ibSelectedId, want);
      assert.equal(page.ibPicked, true);
    }
  });

  it('keeps the rows and says so when a load fails', async () => {
    const page = makePage(['a']);
    page.replies = { a: 'old' };
    await page.runInboxLoad(1);
    const loadedAt = page.ibLoadedAt;
    page.fail = '/api/sessions';
    await page.refreshInbox();
    assert.equal(page.ibRows[0].reply, 'old');
    assert.match(page.el.textContent, /^Could not refresh · Updated/);
    page.fail = '/api/inbox';
    await page.refreshInbox();
    assert.equal(page.ibRows[0].reply, 'old');
    assert.match(page.el.textContent, /^Could not load all last messages/);
    assert.equal(page.ibLoadedAt, loadedAt);
    page.fail = null;
    await page.refreshInbox();
    assert.match(page.el.textContent, /^Updated/);
  });

  it('starts one load at a time, and drops one the dialog no longer waits for', async () => {
    const page = makePage(['a']);
    await page.runInboxLoad(1);
    page.asked.length = 0;
    let release;
    page.hold = new Promise((r) => {
      release = r;
    });
    const first = page.refreshInbox();
    page.refreshInbox();
    assert.equal(page.asked.length, 1);
    page.ibOpenToken = 2;
    page.ibRows = null;
    release();
    await first;
    assert.equal(page.ibRows, null);
    assert.equal(page.asked.length, 1);
  });
});
