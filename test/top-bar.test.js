const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];

function board(saved = {}, { drawerOpen = false } = {}) {
  const stored = new Map(Object.entries(saved));
  const classes = new Set();
  const placed = [];
  const context = vm.createContext({
    sessionView: {
      classList: {
        toggle(c, on = !classes.has(c)) {
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
      },
    },
    store: {
      getItem: (k) => stored.get(k) ?? null,
      setItem: (k, v) => stored.set(k, String(v)),
    },
    shellDrawerEl: () => ({ hidden: !drawerOpen }),
    shellDrawer: { frame: drawerOpen ? { session: 's1' } : null },
    placeShellDrawer: (session) => placed.push(session),
    terminalAvailable: () => false,
    openTerminalManager() {},
  });
  const commands = /^const SP_COMMANDS = \[[\s\S]*?^\];/m.exec(src)[0];
  const key = /^const TOP_BAR_HIDDEN_KEY = .*$/m.exec(src)[0];
  const fns = ['toggleTopBar', 'loadTopBarState'].map(fn).join('\n');
  vm.runInContext(`${key}\n${fns}\n${commands}\nloadTopBarState();`, context);
  const command = vm.runInContext('SP_COMMANDS', context).find((c) => c.id === 'view.toggleTopBar');
  return {
    stored,
    placed,
    offered: () => command.general && command.when(null),
    run: () => command.run(null),
    hidden: () => classes.has('top-bar-hidden'),
  };
}

describe('top bar', () => {
  it('shows by default and one command toggles it, with no session open', () => {
    const b = board();
    assert.equal(b.hidden(), false);
    assert.equal(b.offered(), true);
    b.run();
    assert.equal(b.hidden(), true);
    b.run();
    assert.equal(b.hidden(), false);
  });

  it('keeps the state for the next load', () => {
    const b = board();
    b.run();
    const next = board(Object.fromEntries(b.stored));
    assert.equal(next.hidden(), true);
    next.run();
    assert.equal(board(Object.fromEntries(next.stored)).hidden(), false);
  });

  it('moves an open shell drawer', () => {
    const b = board({}, { drawerOpen: true });
    b.run();
    assert.deepEqual(b.placed, ['s1']);
  });
});
