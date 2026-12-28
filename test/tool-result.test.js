const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readRecentMessages, readFullToolResult } = require('../lib/parsers');
const { scratchConfigDir, startServer } = require('./helpers/server');

const HEAD = 'x'.repeat(1500);
const SID = '11111111-1111-4111-8111-111111111111';

let clock = 0;
const line = (type, content) =>
  JSON.stringify({ type, timestamp: new Date(Date.UTC(2026, 0, 1) + clock++ * 1000).toISOString(), cwd: '/work', sessionId: SID, message: { role: type, content } });
const call = (id) => line('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'make' } }]);
const result = (id, content) => line('user', [{ type: 'tool_result', tool_use_id: id, content }]);
const transcript = (...lines) => `${[line('user', 'start'), ...lines].join('\n')}\n`;

function writeTranscript(t, text) {
  const dir = scratchConfigDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's.jsonl');
  fs.writeFileSync(file, text);
  return file;
}
const toolsOf = (file) => readRecentMessages(file, 10).filter((m) => m.type === 'tool_use');

describe('truncated tool results', () => {
  it('sends the short text and a hash, never the full text', (t) => {
    const [m] = toolsOf(writeTranscript(t, transcript(call('t1'), result('t1', `${HEAD}THE-END`))));
    assert.equal(m.toolResult, `${HEAD}\n... (truncated)`);
    assert.equal(m.toolResultTruncated, true);
    assert.ok(m.toolResultHash);
    assert.ok(!JSON.stringify(m).includes('THE-END'));
  });

  it('adds no hash to a result that fits', (t) => {
    const [m] = toolsOf(writeTranscript(t, transcript(call('t1'), result('t1', HEAD))));
    assert.equal(m.toolResult, HEAD);
    assert.equal(m.toolResultTruncated, false);
    assert.equal(m.toolResultHash, undefined);
  });

  it('gives two results with the same first part different hashes', (t) => {
    const text = transcript(call('t1'), result('t1', `${HEAD}one`), call('t2'), result('t2', `${HEAD}two`));
    const [a, b] = toolsOf(writeTranscript(t, text));
    assert.equal(a.toolResult, b.toolResult);
    assert.notEqual(a.toolResultHash, b.toolResultHash);
  });

  it('changes the message when only the text past the cut changes, and reads the new full text', async (t) => {
    const file = writeTranscript(t, transcript(call('t1'), result('t1', `${HEAD}old`)));
    const [before] = toolsOf(file);
    fs.appendFileSync(file, `${result('t1', [{ type: 'text', text: `${HEAD}new` }])}\n`);
    const [after] = toolsOf(file);
    assert.equal(after.toolResult, before.toolResult);
    assert.notEqual(JSON.stringify(after), JSON.stringify(before));
    assert.equal(await readFullToolResult(file, 't1'), `${HEAD}new`);
  });
});

describe('full tool result routes', () => {
  it('finds a result in the session and in its subagent, each only in its own transcript', async (t) => {
    const dir = scratchConfigDir();
    const project = path.join(dir, 'projects', '-work');
    const agents = path.join(project, SID, 'subagents');
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(project, `${SID}.jsonl`), transcript(call('main1'), result('main1', `${HEAD}MAIN`)));
    fs.writeFileSync(path.join(agents, 'agent-a1.jsonl'), transcript(call('sub1'), result('sub1', `${HEAD}SUB`)));
    const base = await startServer(t, dir);
    const get = async (p) => {
      const r = await fetch(`${base}/api/sessions/${SID}${p}`);
      return { status: r.status, body: await r.json() };
    };

    const log = await get('/agents/a1/messages');
    const m = log.body.messages.find((x) => x.type === 'tool_use');
    assert.equal(m.toolUseId, 'sub1');
    assert.ok(!JSON.stringify(log.body).includes('SUB'));
    assert.equal((await get('/agents/a1/tool-result/sub1')).body.content, `${HEAD}SUB`);

    const main = (await get('/messages')).body.messages.find((x) => x.type === 'tool_use');
    assert.equal(main.toolUseId, 'main1');
    assert.equal((await get('/tool-result/main1')).body.content, `${HEAD}MAIN`);

    assert.equal((await get('/tool-result/sub1')).status, 404);
    assert.equal((await get('/agents/a1/tool-result/main1')).status, 404);
    assert.equal((await get('/agents/nope/tool-result/sub1')).status, 404);
  });
});

const src = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^(async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

function pageWith(reply) {
  const urls = [];
  const names = ['apiPath', 'fetchFullToolResult', 'loadToolOutput', 'getMessageDisplayContent', 'setToolResultSource', 'renderToolResultHtml'];
  const page = vm.runInNewContext(`let _expandIdCounter = 0;\n${names.map(fn).join('\n')}\n({ ${names.join(', ')} })`, {
    currentSessionId: 'open',
    api: async (url) => {
      urls.push(url);
      return reply();
    },
    sanitizeOutput: (s) => s,
    stripAnsi: (s) => s,
    toolOutputHtml: (s) => s,
    escapeHtml: (s) => s,
  });
  return { ...page, urls };
}
const ok = (content) => () => ({ ok: true, json: async () => ({ content }) });
const cutMsg = (extra) => ({ type: 'tool_use', detail: 'make', toolResult: 'short', toolResultTruncated: true, toolUseId: 't1', ...extra });

describe('the page reads the full text on demand', () => {
  it('copies the full output from the transcript the message came from', async () => {
    const page = pageWith(ok('full'));
    const main = cutMsg();
    const sub = cutMsg();
    page.setToolResultSource([main], { sessionId: 's1' });
    page.setToolResultSource([sub], { sessionId: 's1', agentId: 'a1' });
    for (const m of [main, sub, cutMsg()]) {
      assert.deepEqual({ ...(await page.getMessageDisplayContent(m)) }, { content: 'make\n\n--- Output ---\n\nfull', cut: false });
    }
    assert.deepEqual(page.urls, [
      '/api/sessions/s1/tool-result/t1',
      '/api/sessions/s1/agents/a1/tool-result/t1',
      '/api/sessions/open/tool-result/t1',
    ]);
  });

  it('keeps the short text and reports the cut when the load fails', async () => {
    for (const reply of [() => ({ ok: false, status: 404 }), () => Promise.reject(new Error('offline'))]) {
      const got = await pageWith(reply).getMessageDisplayContent(cutMsg());
      assert.deepEqual({ ...got }, { content: 'make\n\n--- Output ---\n\nshort', cut: true });
    }
  });

  it('asks for nothing when the result is not cut', async () => {
    const page = pageWith(ok('full'));
    const got = await page.getMessageDisplayContent(cutMsg({ toolResultTruncated: false }));
    assert.equal(got.content, 'make\n\n--- Output ---\n\nshort');
    assert.equal(page.urls.length, 0);
  });

  it('puts the source on the Show more button', () => {
    const page = pageWith(ok(''));
    const html = page.renderToolResultHtml(cutMsg({ toolResultSource: { sessionId: 's1', agentId: 'a1' } }));
    assert.match(html, /data-tool-use-id="t1" data-session-id="s1" data-agent-id="a1"/);
  });
});
