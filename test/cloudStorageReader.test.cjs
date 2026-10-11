'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createStorageReader } = require('../src/gateway/cloudStorageReader.js');

function fixture() {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const deployment = 'credits-new-azure:' + 'a'.repeat(20) + ':https://test-account.editorlm.com';
  let now = 1000000, mono = now, counter = 0, fault, used = 8n * 1073741824n;
  let fundingEnd = 1300000000;
  let value = { request: { schemaVersion: 1, sequence: 1,
    binding: { activationId: id, cycleId: id, instanceId: id, workspaceId: id, userId: id, bootId: id, generation: 1, deploymentId: deployment },
    diskBinding: { userId: id, workspaceId: id, diskId: '/subscriptions/synthetic/disk', diskUniqueId: id, filesystemUuid: id },
    policy: { controller_id: id, account_id: id, workspace_id: id, instance_id: id, binding_revision: 1,
      assignment_id: id, plan_id: id, plan_revision: 1, quota_gib: 16, registered_disk_gib: 48, observed_at: new Date(now).toISOString(),
      warnings: { revision: 1, first_percent: 80, final_percent: 95 } } },
    device: '123', quotaBytes: String(16n * 1073741824n), observedAtUs: now * 1000, expiresAtUs: now * 1000 + 300000000 };
  const descriptors = new Map(), paths = [], closed = [];
  const info = fd => ({ uid: fault === 'owner' ? 1000 : 0, nlink: fault === 'hardlink' ? 2 : 1,
    mode: fault === 'write' ? 0o666 : 0o644, dev: 1, ino: fd, size: descriptors.get(fd).length,
    isFile: () => true, isSymbolicLink: () => fault === 'link' });
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 4 },
    openSync(path, flags) {
      assert.equal(flags, 4); paths.push(path);
      assert.ok(['/run/editorlm-storage/state.json', '/run/editorlm-funding/state.json'].includes(path));
      if (fault === 'missing') throw Error('missing');
      const body = path.includes('storage') ? value : { schemaVersion: 1, graceUntilUs: fundingEnd,
        binding: { ...value.request.binding, ...(fault === 'funding-owner' ? { userId: other } : {}) } };
      const fd = ++counter; descriptors.set(fd, Buffer.from(JSON.stringify(body))); return fd;
    },
    lstatSync(path, options) {
      if (path.endsWith('.json')) return info(counter);
      if (options?.bigint) return { dev: fault === 'device' ? 124n : 123n };
      return { uid: fault === 'parent-owner' ? 1000 : 0, mode: fault === 'parent-write' ? 0o777 : 0o755,
        isDirectory: () => true, isSymbolicLink: () => fault === 'parent-link' };
    },
    fstatSync: info,
    readSync(fd, buffer) { return descriptors.get(fd).copy(buffer); },
    closeSync(fd) { closed.push(fd); },
    readFileSync(path) { assert.equal(path, '/proc/sys/kernel/random/boot_id'); paths.push(path); return fault === 'boot' ? other : id; },
    statfsSync(path, options) {
      assert.equal(path, '/srv/editorlm'); assert.equal(options.bigint, true); paths.push(path);
      if (fault === 'statfs') throw Error('unavailable');
      return { bsize: 1n, blocks: 3n * 2305843008139952128n, bfree: 3n * 2305843008139952128n - used,
        ...(fault === 'negative' ? { bfree: -1n } : {}) };
    },
  };
  const read = vm.runInNewContext(`(${createStorageReader.toString()})(${JSON.stringify(deployment)})`, {
    require: name => { assert.equal(name, 'node:fs'); return fs; }, Buffer,
    Date: { now: () => now, parse: Date.parse }, process: { platform: 'linux', hrtime: { bigint: () => BigInt(mono) * 1000000n } },
  });
  return { read: () => JSON.parse(JSON.stringify(read())), paths, closed, descriptors,
    fundingUntil: value => { fundingEnd = value; },
    at: (wall, clock = wall) => { now = wall; mono = clock; }, used: v => { used = v; },
    set: mutate => { value = mutate(structuredClone(value)); }, fault: v => { fault = v; } };
}

test('quota uses the mounted volume, not registered capacity, and frees admission after data is removed', () => {
  const f = fixture();
  assert.equal(f.read().usedBytes, '8589934592');
  assert.equal(f.read().quotaBytes, '17179869184');
  assert.equal(f.read().state, 'available');
  assert.deepEqual(f.read().warningPolicy, { revision: 1, firstPercent: 80, finalPercent: 95 });
  assert.match(f.read().warningScope, /credits-new-azure/);
  f.used(16n * 1073741824n); assert.equal(f.read().state, 'full');
  f.used(17n * 1073741824n); assert.equal(f.read().state, 'full');
  f.used(15n * 1073741824n); assert.equal(f.read().state, 'available');
  assert.equal(f.closed.length, f.descriptors.size);
  assert.ok(f.paths.every(path => !path.includes('Documents') && !path.includes('account-bridge')));
});

test('untrusted paths, foreign disk/boot/funding identity and failed measurements cannot admit new work', () => {
  for (const fault of ['missing', 'owner', 'hardlink', 'write', 'link', 'parent-owner', 'parent-write', 'parent-link', 'boot', 'device', 'funding-owner', 'statfs', 'negative']) {
    const f = fixture(); f.fault(fault); assert.equal(f.read().state, 'unknown', fault);
    assert.equal(f.closed.length, f.descriptors.size);
  }
});

test('expiry and backward wall-clock movement cannot extend a storage policy', () => {
  const f = fixture(); assert.equal(f.read().state, 'available');
  f.at(999000, 1300000); assert.equal(f.read().state, 'unknown');
  const g = fixture(); g.at(1300000); assert.equal(g.read().state, 'unknown');
  const h = fixture(); h.at(999000); assert.equal(h.read().state, 'unknown');
});

test('last verified quota remains available through the approved funding grace but cannot renew itself', () => {
  const f = fixture(), end = (1000000 + 3 * 3600000) * 1000;
  f.fundingUntil(end); f.set(v => ({ ...v, expiresAtUs: end }));
  assert.equal(f.read().state, 'available');
  f.at(1000000 + 2 * 3600000); assert.equal(f.read().state, 'available');
  f.fundingUntil(end + 3600000000);
  f.at(end / 1000); assert.equal(f.read().state, 'unknown', 'Funding renewal alone cannot refresh a stale quota');
});

test('only a new sequence can change quota and older policy cannot replace it', () => {
  const f = fixture(); f.read();
  f.set(v => { v.quotaBytes = '8589934592'; v.request.policy.quota_gib = 8; return v; });
  assert.equal(f.read().state, 'unknown');
  f.set(v => { v.request.sequence = 2; return v; }); assert.equal(f.read().state, 'full');
  f.set(v => { v.request.sequence = 1; return v; }); assert.equal(f.read().state, 'unknown');
});

test('changed administrator thresholds arrive only in a fresh published observation', () => {
  const f=fixture(); const first=f.read();
  f.set(v=>{v.request.policy.warnings={revision:2,first_percent:63,final_percent:87};return v;});
  assert.equal(f.read().state,'unknown');
  f.set(v=>{v.request.sequence++;return v;});
  assert.deepEqual(f.read().warningPolicy,{revision:2,firstPercent:63,finalPercent:87});
  assert.equal(f.read().warningScope,first.warningScope);
  assert.equal(f.read().quotaBytes,first.quotaBytes);
});

test('large valid disk quotas and byte counts remain exact beyond safe integer range', () => {
  const f = fixture();
  const quota = 2305843008139952128n;
  f.set(v => { v.request.policy.quota_gib = 2147483647; v.quotaBytes = quota.toString(); return v; });
  f.used(quota - 1n); assert.equal(f.read().state, 'available');
  assert.equal(f.read().usedBytes, String(quota - 1n)); assert.equal(f.read().quotaBytes, String(quota));
  f.used(quota); assert.equal(f.read().state, 'full');
});

test('malformed metadata and a different running activation are never silently accepted', () => {
  for (const mutate of [
    v => { v.request.policy.quota_gib = true; return v; }, v => { v.request.policy.binding_revision = true; return v; },
    v => { delete v.request.policy.warnings; return v; },
    v => { v.request.policy.warnings.first_percent = true; return v; },
    v => { v.request.policy.warnings.final_percent = 80; return v; },
    v => { v.request.policy.warnings.revision = 0; return v; },
    v => { v.request.policy.warnings.extra = 1; return v; },
    v => { v.quotaBytes = '999'; return v; }, v => { v.request.sequence = true; return v; },
    v => { v.request.extra = true; return v; }, v => { v.expiresAtUs++; return v; },
    v => { v.request.binding.deploymentId = 'legacy'; return v; },
    v => { v.request.policy.instance_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; return v; },
  ]) { const f = fixture(); f.set(mutate); assert.equal(f.read().state, 'unknown'); }
  const f = fixture(); f.read(); f.set(v => { v.request.sequence++; v.request.binding.generation++; return v; });
  assert.equal(f.read().state, 'unknown');
});
