const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { until } = require('./helpers/wait');

const run = promisify(execFile);
const WINDOWS = process.platform === 'win32';
let ptyAvailable = false;
try {
  require('@lydell/node-pty');
  ptyAvailable = true;
} catch { /* backend not installed on this platform */ }

// Runs in a process of its own, because what goes wrong ends the process, sometimes without an error.
const PROGRAM = `
  const pty = require('@lydell/node-pty');
  const { safePty } = require('./lib/safe-pty');
  const [dll, command, when, ...calls] = process.argv.slice(1);
  const shell = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', command]] : ['sh', ['-c', command]];
  const p = pty.spawn(...shell, { cols: 80, rows: 24, ...(process.platform === 'win32' && { useConptyDll: dll === 'dll' }) });
  safePty(p);
  const say = {
    resize: () => p.resize(90, 30), write: () => p.write('x'.repeat(5000)), kill: () => p.kill(), flow: () => { p.pause(); p.resume(); },
    tick: () => new Promise((resolve) => setTimeout(resolve, 30)),
  };
  const act = async () => { for (const c of calls) await say[c](); };
  // Windows: node-pty refuses a resize from here on, and reports the end later.
  const gone = () => {
    if (p._agent) return p._agent.exitCode !== undefined;
    try { process.kill(p.pid, 0); return false; } catch { return true; }
  };
  let seen = '';
  let acted = false;
  const once = () => { if (!acted) { acted = true; act(); } };
  p.onData((d) => { seen += d; if (when === 'live' && seen.includes('ready')) once(); });
  p.onExit(() => setTimeout(() => { once(); setTimeout(() => { console.log('survived'); process.exit(0); }, 100); }, when === 'after' ? 20 : 0));
  if (when === 'first') once();
  // The program ends before its first output is read.
  if (when === 'blocked') { once(); p._socket.on('ready_datapipe', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)); }
  if (when === 'ended') { const t = setInterval(() => { if (seen && gone()) { clearInterval(t); once(); } }, 1); }
`;

const QUICK = 'echo ready';
const LONG = WINDOWS ? 'echo ready& pause' : 'echo ready; read x';

describe('a built-in terminal whose program ended', { skip: !ptyAvailable, concurrency: 4 }, () => {
  for (const host of WINDOWS ? ['dll', 'system'] : ['-']) {
    for (const [name, command, when, ...calls] of [
      ['a resize, input and a kill before node-pty tells the end', QUICK, 'ended', 'resize', 'write', 'write', 'write', 'flow', 'kill'],
      ['a resize, input and a kill after the end', QUICK, 'after', 'resize', 'write', 'flow', 'kill'],
      ['a resize that waited for the first output', QUICK, 'blocked', 'resize', 'write'],
      ['two kills', LONG, 'live', 'kill', 'kill'],
      ['two kills before the first output', LONG, 'first', 'kill', 'kill'],
      ['a resize and input after a kill', LONG, 'live', 'kill', 'resize', 'write', 'tick', 'resize', 'write', 'kill'],
    ]) {
      it(`outlives ${name} (${host})`, async () => {
        const { stdout } = await run(process.execPath, ['-e', PROGRAM, '--', host, command, when, ...calls], { cwd: `${__dirname}/..`, timeout: 20000 });
        assert.match(stdout, /survived/);
      });
    }
  }
});

describe('a built-in terminal that runs', { skip: !ptyAvailable }, () => {
  it('gets the last size that came before its first output, and each one after it', async () => {
    const pty = require('@lydell/node-pty');
    const { safePty } = require('../lib/safe-pty');
    // On Windows a running Node does not see a new size, so each line comes from a new one.
    const code = "const {spawnSync}=require('child_process');for(;;)spawnSync(process.execPath,['-p','\\'[\\'+process.stdout.columns+\\']\\''],{stdio:'inherit'})";
    const p = safePty(pty.spawn(process.execPath, ['-e', code], { cols: 80, rows: 24 }));
    let seen = '';
    p.onData((d) => { seen += d; });
    p.resize(95, 24);
    p.resize(101, 24);
    try {
      await until(() => seen.includes('[101]'), 10000);
      p.resize(117, 24);
      await until(() => seen.includes('[117]'), 10000);
      assert.equal(p.cols, 117);
    } finally {
      p.kill();
    }
  });
});
