'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {forwardVersion} = require('./forward-version.cjs');

function fixture(version) {
  const pkg = {name: 'editorlm', version};
  const lock = {...pkg, packages: {'': {...pkg}, 'node_modules/example': {version}}};
  return {pkg, lock};
}

test('a private next update changes only the app and root lock versions', () => {
  const {pkg, lock} = fixture('2.7.34');
  const target = forwardVersion(pkg, lock);
  assert.equal(target, '2.7.60034');
  assert.equal(pkg.version, target);
  assert.equal(lock.version, target);
  assert.equal(lock.packages[''].version, target);
  assert.equal(lock.packages['node_modules/example'].version, '2.7.34');
  assert.throws(() => forwardVersion(pkg, lock));
});

test('the first patch in a new series and its successor keep independent private targets', () => {
  const {pairVersions,privateTarget} = require('./registration-versions.cjs');
  for (const [base,target] of [['2.7.66','2.7.60066'],['2.8.0','2.8.60000'],['2.8.1','2.8.60001']]) {
    const {pkg,lock}=fixture(base);
    assert.equal(forwardVersion(pkg,lock),target);
    assert.equal(privateTarget(base),target);
    assert.deepEqual(pairVersions(base,true),{base,target});
    assert.deepEqual([pkg.version,lock.version,lock.packages[''].version],[target,target,target]);
    assert.equal(lock.packages['node_modules/example'].version,base);
    assert.throws(()=>forwardVersion(pkg,lock));
    assert.throws(()=>pairVersions(target,false));
  }
});

test('a malformed or inconsistent next update fails before either manifest changes', () => {
  for (const version of ['2.7.5536', '2.7.01', '2.7.34-test', '2.7.34.1', 'v2.7.34']) {
    const {pkg, lock} = fixture(version);
    assert.throws(() => forwardVersion(pkg, lock));
    assert.deepEqual({pkg, lock}, fixture(version));
  }
  const {pkg, lock} = fixture('2.7.34');
  lock.packages[''].version = '2.7.33';
  assert.throws(() => forwardVersion(pkg, lock));
  assert.equal(pkg.version, '2.7.34');
});
