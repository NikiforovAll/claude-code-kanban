// Loaded by the page as a plain script and by cli.js through require, so the session card and
// `session view` measure a session's context against the same limit.

/**
 * How much of its context a session uses, measured against the auto-compact point when it comes
 * before the end of the model window.
 * @param {{context_window_size?: number, used_percentage?: number}} contextWindow
 * @param {{window: number|null, pct: number|null}|null|undefined} autoCompact
 */
function contextUse(contextWindow, autoCompact) {
  const modelSize = contextWindow.context_window_size || 0;
  const usedPct = contextWindow.used_percentage || 0;
  const usedTokens = (usedPct / 100) * modelSize;
  const compactAt =
    modelSize > 0 && autoCompact
      ? (Math.min(modelSize, autoCompact.window || modelSize) * (autoCompact.pct || 100)) / 100
      : 0;
  const compacts = compactAt > 0 && compactAt < modelSize;
  const size = compacts ? compactAt : modelSize;
  return { modelSize, size, compacts, usedTokens, pct: compacts ? Math.min(100, (usedTokens / size) * 100) : usedPct };
}

if (typeof module === 'object' && module.exports) module.exports = { contextUse };
