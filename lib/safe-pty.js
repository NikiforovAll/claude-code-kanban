'use strict';

// node-pty ends this process, and every terminal in it, when a call comes after the program of one terminal ended.
// A caller cannot check for that: the end is reported up to a second later, and on Windows node-pty also puts calls
// off until the first output, where no try of the caller reaches them.

const LATE = process.platform === 'win32';

// Changes `proc` itself, because its pid changes and callers compare terminals by identity.
function safePty(proc) {
  const resize = proc.resize.bind(proc);
  const kill = proc.kill.bind(proc);
  let hasOutput = !LATE;
  let size = null;
  let killed = false;

  const apply = () => {
    if (!size || killed) return;
    const [cols, rows] = size;
    size = null;
    try {
      resize(cols, rows);
    } catch { /* the program ended */ }
  };

  if (LATE) {
    const first = proc.onData(() => {
      first?.dispose();
      // node-pty takes calls once every listener of the first output ran.
      setImmediate(() => {
        hasOutput = true;
        apply();
      });
    });
    // Input for a program that ended: nothing in node-pty's own API tells of this error.
    proc._agent?.inSocket?.on('error', () => {});
  }

  proc.resize = (cols, rows) => {
    size = [cols, rows];
    if (hasOutput) apply();
  };
  // The ConPTY that node-pty ships crashes the process on a second one.
  proc.kill = () => {
    if (killed) return;
    killed = true;
    kill();
  };
  return proc;
}

module.exports = { safePty };
