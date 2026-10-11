'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../out/src/project/transfer/deployment.js'), 'utf8');

function route({ platform = 'linux', missing = false, changedPath, changed = {}, value = '{"target":"dedicated-test"}' } = {}) {
  const exports = {};
  vm.runInNewContext(source, {
    exports, process: { platform }, require: name => {
      assert.equal(name, 'node:fs');
      return {
        lstatSync: path => {
          if (missing) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          return { uid: 0, mode: 0o100640, size: 30, isSymbolicLink: () => false,
            isFile: () => true, ...(path === changedPath ? changed : {}) };
        },
        readFileSync: () => value,
      };
    },
  });
  return exports.transferDeployment();
}

test('only the root-managed Linux target enables private test transfer routing', () => {
  const result = route();
  assert.equal(result.origin, 'https://test-cloud.editorlm.com');
  assert.equal(result.apiPrefix, '/api/editorlm/transfers');
  assert.equal(route({ platform: 'win32' }), undefined);
  assert.equal(route({ missing: true }), undefined);
});

test('user-writable or symlinked deployment configuration cannot redirect account tokens', () => {
  for (const changedPath of ['/etc', '/etc/editorlm', '/etc/editorlm/deployment.json']) {
    for (const changed of [{ uid: 1000 }, { mode: 0o100666 }, { isSymbolicLink: () => true }]) {
      assert.throws(() => route({ changedPath, changed }), /transfer_deployment_invalid/);
    }
  }
});

test('arbitrary destinations, extra configuration and invalid files fail closed', () => {
  for (const value of ['null', '{}', '{"target":"other"}', '{"target":"dedicated-test","origin":"https://other.example"}']) {
    assert.throws(() => route({ value }), /transfer_deployment_invalid/);
  }
  for (const changed of [{ size: 1025 }, { isFile: () => false }]) {
    assert.throws(() => route({ changedPath: '/etc/editorlm/deployment.json', changed }), /transfer_deployment_invalid/);
  }
});
