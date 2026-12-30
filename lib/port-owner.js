// The processes that listen on a port, and when a process started. Each answer is one OS call; on Windows the start time needs
// PowerShell (about 0.5 s), so callers ask for it only for a process they are about to trust or stop.
const { execFile } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
const TIMEOUT_MS = 10_000;

function output(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
      resolve({ missing: !!error && (typeof error.code !== 'number' || error.killed), stdout: stdout || '' });
    });
  });
}

const unique = (pids) => [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];

// By the foreign address of a listening socket, because netstat translates its state column.
function parseNetstat(stdout, port) {
  return unique(
    stdout.split(/\r?\n/).flatMap((line) => {
      const [proto, local, foreign, , pid] = line.trim().split(/\s+/);
      return proto === 'TCP' && local?.endsWith(`:${port}`) && /^(0\.0\.0\.0|\[::\]):0$/.test(foreign) ? [Number(pid)] : [];
    }),
  );
}

const parseSs = (stdout) => unique([...stdout.matchAll(/\bpid=(\d+)/g)].map((m) => Number(m[1])));

// Null when the system gives no answer.
async function listeners(port) {
  if (WINDOWS) {
    const { missing, stdout } = await output('netstat', ['-ano']);
    return missing ? null : parseNetstat(stdout, port);
  }
  const lsof = await output('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (!lsof.missing) return unique(lsof.stdout.split('\n').map(Number));
  const ss = await output('ss', ['-Hltnp', `sport = :${port}`]);
  const pids = parseSs(ss.stdout);
  return pids.length ? pids : null;
}

// In ms, or null when the process is gone or the system gives no answer.
async function startTime(pid) {
  const { stdout } = WINDOWS
    ? await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `([DateTimeOffset](Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`])
    : await output('ps', ['-o', 'lstart=', '-p', String(pid)]);
  const text = stdout.trim();
  const at = WINDOWS ? Number(text) : Date.parse(text);
  return text && Number.isFinite(at) ? at : null;
}

module.exports = { listeners, startTime, parseNetstat, parseSs };
