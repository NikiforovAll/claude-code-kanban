const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomPort } = require('./free-port');

// A Windows watcher under an 8.3 short path crashes the server.
const scratchConfigDir = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cck-server-')));

// Starts the real server on a free port and gives its URL. The end of the test stops it and deletes `dir`.
async function launchServer(dir) {
  const env = { ...process.env, CCK_TERMINALS_FILE: path.join(dir, 'terminals.json'), CCK_ADDON_PORTS_FILE: path.join(dir, 'addon-ports.json') };
  for (const k of ['CCK_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_HUB', 'HUB_URL', 'HUB_APP_SETTINGS', 'HUB_APP_URL', 'HUB_KEPT_TERMINALS', 'CCK_TERMINAL_SERVER', 'PORT']) delete env[k];
  const child = spawn(process.execPath, [path.join(__dirname, '../../server.js'), '--port', String(randomPort()), '--dir', dir], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const stop = async () => {
    const gone = once(child, 'exit');
    child.kill();
    await gone;
  };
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
  return { base, stop };
}

async function startServer(t, dir) {
  const { base, stop } = await launchServer(dir);
  t.after(async () => {
    await stop();
    // Not rmSync: on Windows it does not wait between its retries.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return base;
}

module.exports = { launchServer, scratchConfigDir, startServer };
