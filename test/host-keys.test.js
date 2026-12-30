const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('fs');
const path = require('path');
const vm = require('vm');

const src = readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const list = (name) => new RegExp(`^const ${name} = \\[[\\s\\S]*?\\]?\\)*;$`, 'm').exec(src)[0];

function claimsOf({ plainKeys, split = false } = {}) {
  const frame = () => {
    const f = { src: 'http://localhost:4172/', hostPlainKeys: plainKeys, keys: [] };
    f.contentWindow = { postMessage: (m) => (f.keys = m.keys) };
    return f;
  };
  const tab = frame();
  const rail = frame();
  vm.runInNewContext(
    `let terminalClaimsQueued = false;
    ${list('PANE_CLAIMS')}
    ${list('DOCK_CLAIMS')}
    ${list('REVIEW_SEND_CLAIMS')}
    ${list('SPLIT_FILL_CLAIMS')}
    const splitFillClaims = () => (splitKeysClaimed ? SPLIT_FILL_CLAIMS : []);
    ${['bridgeClaims', 'comboClaims', 'isMenuKey', 'sendHostKeys', 'pushTerminalClaims'].map(fn).join('\n')}
    pushTerminalClaims();`,
    {
      URL,
      queueMicrotask: (run) => run(),
      termFrame: {},
      splitKeysClaimed: split,
      kanbotState: {},
      shellFrames: new Map(),
      bridgedFrameEls: () => [],
      urlPaneFrames: () => [tab],
      dockFrameEls: () => [rail],
      keyClaims: () => ({ keys: [], forward: ['ctrl+alt+w'] }),
      ZOOM_CLAIMS: [],
      reviewItems: () => ['a comment that waits'],
      sendBridgeClaimsAll() {},
      sendFrameClaims() {},
      postToKanbotFrame() {},
      terminalFrameSend() {},
      hasTerminalTab: () => false,
    },
  );
  return { tab: tab.keys, rail: rail.keys };
}

const hasHubKey = (keys) => keys.some((k) => k.ctrlKey && k.altKey && k.code === 'KeyW');

describe('keys an add-on page hands back', () => {
  it('include the hub keys, on the rail and in a tab', () => {
    const { tab, rail } = claimsOf();
    assert.ok(hasHubKey(rail));
    assert.ok(hasHubKey(tab));
  });

  it('leave Ctrl+Enter to the page while review comments wait', () => {
    const { tab, rail } = claimsOf();
    const isSend = (k) => k.ctrlKey && k.key === 'Enter';
    assert.ok(!tab.some(isSend));
    assert.ok(!rail.some(isSend));
  });

  it('include Alt+Enter in a tab only while a split is on screen', () => {
    const fills = (o) => claimsOf(o).tab.some((k) => k.altKey && k.key === 'Enter');
    assert.equal(fills(), false);
    assert.equal(fills({ split: true }), true);
  });

  it('include the menu key, so the menu of the tab opens from the page', () => {
    const { tab, rail } = claimsOf();
    for (const keys of [tab, rail]) {
      assert.ok(keys.some((k) => k.key === 'F10' && k.shiftKey));
      assert.ok(keys.some((k) => k.key === 'ContextMenu'));
    }
  });

  it('include a plain key only when the page names it', () => {
    assert.ok(!claimsOf().tab.some((k) => k.key === '|'));
    assert.ok(claimsOf({ plainKeys: ['|'] }).tab.some((k) => k.key === '|'));
  });
});
