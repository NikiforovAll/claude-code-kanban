'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Runs inside the scratch viewer's page, whose parent is this app's page. The parent sends the presses
// it wants (the hub's combos, and the claims of a cck pane around it); the bridge hands those back,
// so Ctrl+` and the hub keys work while the viewer has focus. The viewer itself is not changed.
function frameSide(K) {
  let combos = new Set();
  let sigs = new Set();
  // From Ctrl+Tab until the release of Ctrl, every key is for Kanban's strip of sessions.
  let held = false;
  const post = (m) => parent.postMessage({ type: 'scratchpads:key', ...m }, '*');
  const release = (event) => {
    if (held) post({ event, key: 'Control' });
    held = false;
  };
  const FIELDS = 'input, textarea, select, [contenteditable]';
  addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.type !== 'scratchpads:keys') return;
    combos = new Set(e.data.combos);
    sigs = new Set(e.data.sigs);
  });
  addEventListener(
    'keydown',
    (e) => {
      // The release of Ctrl was lost. The SDK in the page around sees it from a keydown without Ctrl.
      if (!e.ctrlKey && e.key !== 'Escape') release('keydown');
      const strip = e.key === 'Tab' && e.ctrlKey;
      if (!held) {
        // The viewer replays the keys of its own frames, but not the release of Ctrl.
        if (strip ? !e.isTrusted : e.target?.closest?.(FIELDS)) return;
        if (!combos.has(K.comboOf(e)) && !K.keySigs(e).some((s) => sigs.has(s))) return;
      }
      held = strip || (held && e.key !== 'Escape');
      e.preventDefault();
      e.stopImmediatePropagation();
      // Key names only, so any parent origin may read them.
      post({ key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey });
    },
    true,
  );
  addEventListener('keyup', (e) => e.key === 'Control' && release('keyup'), true);
  addEventListener('blur', () => release('blur'));
  parent.postMessage({ type: 'scratchpads:ready' }, '*');
}

/** The script added to each viewer page, or '' when the hub's SDK (and so keys.js) is not there. */
function bridgeScript(sdkServer = process.env.HUB_SDK_SERVER) {
  if (!sdkServer) return '';
  let keys;
  try {
    keys = fs.readFileSync(path.join(path.dirname(sdkServer), 'keys.js'), 'utf8');
  } catch {
    return '';
  }
  return `(() => {\n${keys}\n(${frameSide})(ClaudeHubKeys);\n})();`;
}

module.exports = { bridgeScript };
