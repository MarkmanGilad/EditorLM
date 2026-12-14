'use strict';

// A private update target built from the exact release commit. Keep the next
// real patch free in immutable storage and stay within Windows version fields.
const fs = require('node:fs');
const assert = require('node:assert/strict');

function forwardVersion(manifest, lock) {
  assert.equal(manifest.name, 'editorlm');
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.packages[''].name, manifest.name);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  const parts = /^(\d+)\.(\d+)\.(0|[1-9]\d{0,3})$/.exec(manifest.version);
  assert(parts && Number(parts[3]) <= 5535, 'Expected an ordinary release version');
  const next = parts[1] + '.' + parts[2] + '.' + (60000 + Number(parts[3]));
  manifest.version = lock.version = lock.packages[''].version = next;
  return next;
}

if (require.main === module) {
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(process.env.GITHUB_REF, 'refs/heads/desktop');
  const read = path => JSON.parse(fs.readFileSync(path, 'utf8'));
  const {inputs} = read(process.env.GITHUB_EVENT_PATH);
  for (const key of ['forward_update_test', 'package_candidate', 'public_pilot_candidate']) {
    assert.equal(String(inputs[key]), 'true');
  }
  const pkg = read('package.json'), lock = read('package-lock.json');
  const base = pkg.version, target = forwardVersion(pkg, lock);
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  fs.writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
  console.log(JSON.stringify({base, target, privateUpdateTest: true}));
}
module.exports = {forwardVersion};
