'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createReader } = require('../infrastructure/azure/cloud-funding-admission.cjs');

function fixture(factory = createReader) {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ref = 'a'.repeat(20), origin = 'https://synthetic.invalid';
  let now = 1000000, mono = 1000000, seq = 0, fault;
  let grant = { schemaVersion: 1, sequence: 1, observedAtUs: now * 1000, coveredUntilUs: (now + 1000) * 1000,
    graceUntilUs: (now + 3000) * 1000, drain: false, reason: null,
    binding: { activationId: id, cycleId: id, instanceId: id, workspaceId: id, userId: id,
      bootId: id, generation: 1, deploymentId: `credits-new-azure:${ref}:${origin}` } };
  const descriptors = new Map(), paths = [], closed = [];
  const info = fd => ({ uid: fault === 'owner' ? 1000 : 0, nlink: fault === 'hardlink' ? 2 : 1,
    mode: fault === 'write' ? 0o666 : 0o644, dev: 1, ino: fd, size: descriptors.get(fd).length,
    isFile: () => true, isSymbolicLink: () => fault === 'link' });
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 4 },
    openSync(path, flags) {
      assert.equal(flags, 4); paths.push(path);
      assert.ok(['/run/editorlm-funding/state.json', '/etc/editorlm/service-deployment.json'].includes(path));
      if (fault === 'missing') throw Error('file missing');
      const value = path.endsWith('state.json') ? grant : { accountDeployment: { projectRef: ref, origin } };
      const fd = ++seq; descriptors.set(fd, Buffer.from(JSON.stringify(value))); return fd;
    },
    lstatSync(path) {
      if (path.endsWith('.json')) return info(seq);
      return { uid: fault === 'parent-owner' ? 1000 : 0, mode: 0o755,
        isDirectory: () => true, isSymbolicLink: () => fault === 'parent-link' };
    },
    fstatSync: info,
    readSync(fd, buffer) { return descriptors.get(fd).copy(buffer); },
    closeSync(fd) { closed.push(fd); },
    readFileSync(path) {
      assert.equal(path, '/proc/sys/kernel/random/boot_id'); paths.push(path);
      return fault === 'boot' ? 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' : id;
    },
  };
  const read = vm.runInNewContext(`(${factory.toString()})()`, {
    require: name => { assert.equal(name, 'node:fs'); return fs; }, Buffer,
    Date: { now: () => now }, process: { platform: 'linux', hrtime: { bigint: () => BigInt(mono) * 1000000n } },
  });
  return { read: () => JSON.parse(JSON.stringify(read())), paths, closed, descriptors,
    at: (wall, clock = wall) => { now = wall; mono = clock; },
    set: mutate => { grant = mutate(structuredClone(grant)); },
    fault: value => { fault = value; } };
}

test('shared native reader follows paid coverage, grace and drain without contacting a service', () => {
  const f = fixture();
  assert.deepEqual(f.read(), { state: 'funded' });
  f.at(1001000); assert.deepEqual(f.read(), { state: 'grace' });
  f.at(1003000); assert.deepEqual(f.read(), { state: 'draining', reason: 'account_service_unavailable' });
  assert.equal(f.closed.length, f.descriptors.size);
  assert.ok(f.paths.every(path => !path.includes('account-bridge') && !path.includes('project')));
});

test('compiled product and native build entry enforce the same protected grant and expiry boundary', () => {
  const compiled = require('../out/src/gateway/cloudFundingReader.js').createReader;
  for (const factory of [compiled, createReader]) {
    const f = fixture(factory);
    assert.equal(f.read().state, 'funded');
    f.at(1001000); assert.equal(f.read().state, 'grace');
    f.at(1003000); assert.equal(f.read().state, 'draining');
    const untrusted = fixture(factory); untrusted.fault('owner'); assert.equal(untrusted.read().state, 'unknown');
  }
});

test('clock rollback or old grants cannot buy additional funded time', () => {
  const f = fixture(); assert.equal(f.read().state, 'funded');
  f.at(999000, 1003000); assert.equal(f.read().state, 'draining');
  f.set(value => ({ ...value, sequence: 2, drain: true, reason: 'funding_denied' })); assert.equal(f.read().state, 'draining');
  f.set(value => ({ ...value, sequence: 1, drain: false })); assert.equal(f.read().state, 'unknown');
  const same = fixture(); same.read(); same.set(value => ({ ...value, coveredUntilUs: value.coveredUntilUs + 100 }));
  assert.equal(same.read().state, 'unknown', 'An equal sequence cannot change the grant');
});

test('only a new matching grant can extend coverage and explicit denial overrides paid time', () => {
  const f = fixture(); f.read(); f.at(1001000);
  f.set(value => ({ ...value, sequence: 2, coveredUntilUs: value.coveredUntilUs + 1000_000, graceUntilUs: value.graceUntilUs + 1000_000 }));
  assert.equal(f.read().state, 'funded');
  f.set(value => ({ ...value, sequence: 3, drain: true, reason: 'funding_denied' })); assert.equal(f.read().state, 'draining');
  assert.equal(f.read().reason, 'funding_denied');
  f.set(value => ({ ...value, sequence: 4, binding: { ...value.binding, generation: 2 } }));
  assert.equal(f.read().state, 'unknown', 'A running reader never adopts another activation binding');
});

test('missing, untrusted, foreign or malformed metadata never admits work', () => {
  for (const fault of ['missing', 'owner', 'hardlink', 'write', 'link', 'parent-owner', 'parent-link', 'boot']) {
    const f = fixture(); f.fault(fault); assert.equal(f.read().state, 'unknown', fault);
    assert.equal(f.closed.length, f.descriptors.size);
  }
  for (const change of [
    value => ({ ...value, sequence: true }), value => ({ ...value, drain: 'false' }),
    value => ({ ...value, extra: 'ignored?' }), value => ({ ...value, coveredUntilUs: 0 }),
    value => ({ ...value, observedAtUs: Number.MAX_SAFE_INTEGER + 1 }),
    value => ({ ...value, binding: { ...value.binding, deploymentId: 'legacy' } }),
  ]) {
    const f = fixture(); f.set(change); assert.equal(f.read().state, 'unknown');
  }
});
