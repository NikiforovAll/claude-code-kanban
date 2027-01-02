const os = require('node:os');

function fakePty({ holdExit = false } = {}) {
  const spawned = [];
  const treeKills = [];
  const boosts = [];
  return {
    spawned,
    treeKills,
    killTrees(pids) { treeKills.push(pids); },
    boosts,
    priority: {
      raise(pid) { boosts.push(['raise', pid]); return os.constants.priority.PRIORITY_NORMAL; },
      restore(pid, before) { boosts.push(['restore', pid, before]); },
    },
    spawn(file, args, opts) {
      let onExit = () => {};
      const readers = new Set();
      const p = {
        pid: 100000 + spawned.length, file, args, opts, env: opts?.env, written: [], emit: (d) => { for (const cb of [...readers]) cb(d); },
        onData(cb) { readers.add(cb); return { dispose: () => readers.delete(cb) }; }, onExit(cb) { onExit = cb; }, write(d) { p.written.push(d); }, resize() {}, pause() {}, resume() {},
        exit() { onExit({ exitCode: 0 }); },
        kill() { if (!holdExit) setImmediate(() => onExit({ exitCode: 0 })); },
      };
      spawned.push(p);
      return p;
    },
  };
}

module.exports = { fakePty };
