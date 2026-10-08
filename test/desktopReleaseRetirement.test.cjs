'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process'), path = require('node:path');
const root = path.resolve(__dirname, '..');
test('retired release entry points stop before packaging, credentials or upload', () => {
  for (const script of ['desktop-release-retired.cjs', 'promote-installers.cjs', 'upload-installers.cjs']) {
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', script)], { cwd: root, encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1, script); assert.match(result.stderr, /EditorLM is cloud-only/); assert.equal(result.stdout, '');
  }
});
test('public desktop release npm commands cannot invoke archived builders', () => {
  const scripts = require('../package.json').scripts;
  for (const name of ['package:installer','package:macos','package:release','publish:installers','upload:installers','install:local']) {
    assert.equal(scripts[name], 'node scripts/desktop-release-retired.cjs', name);
  }
});
