const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { existingPaths } = require('../lib/existing-paths');

describe('existingPaths', () => {
  let root;
  before(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'existing-paths-'));
    mkdirSync(path.join(root, 'sub', 'lib'), { recursive: true });
    writeFileSync(path.join(root, 'sub', 'lib', 'a.js'), '');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('finds files and folders under the first base that has them', async () => {
    const sub = path.join(root, 'sub');
    assert.deepEqual(await existingPaths(['lib/a.js', 'sub/lib', 'origin/main'], [sub, root]), {
      'lib/a.js': path.join(sub, 'lib', 'a.js'),
      'sub/lib': path.join(sub, 'lib'),
    });
  });

  it('ignores bad input and relative bases', async () => {
    assert.deepEqual(await existingPaths(undefined, undefined), {});
    assert.deepEqual(await existingPaths([1, null, 'lib/a.js'], ['sub', 5]), {});
  });
});
