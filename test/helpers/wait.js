const assert = require('node:assert/strict');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (!check() && Date.now() < end) await wait(5);
  assert.ok(check(), `not reached: ${check}`);
}

module.exports = { wait, until };
