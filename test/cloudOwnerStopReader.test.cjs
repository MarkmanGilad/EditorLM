const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { createOwnerStopReader } = require('../src/gateway/cloudOwnerStopReader.js');
const id = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const requestId = 'a'.repeat(64), deployment = 'credits-new-azure:' + 'a'.repeat(20) + ':https://accounts-test.editorlm.com';
const permitPath = '/run/editorlm-owner-stop/permit.json', fundingPath = '/run/editorlm-funding/state.json';
function fixture() {
  let now = 1000000, mono = now, fault;
  const binding = { deploymentId: deployment, userId: id, workspaceId: id, instanceId: id,
    generation: 1, activationId: id, cycleId: id, bootId: id };
  let permit = { schemaVersion: 1, requestId, binding, issuedAtUs: now * 1000, expiresAtUs: (now + 300000) * 1000 };
  let funding = { binding: structuredClone(binding) };
  const opened = new Map(), closed = [], paths = [];
  const info = (path, file = path.endsWith('.json')) => ({
    uid: fault === 'owner' && path === permitPath || fault === 'parent-owner' && !file ? 1000 : 0,
    mode: fault === 'write' ? 0o666 : 0o644, nlink: fault === 'hardlink' ? 2 : 1,
    dev: 1, ino: 1, size: Buffer.byteLength(JSON.stringify(path === permitPath ? permit : funding)),
    isFile: () => file, isDirectory: () => !file, isSymbolicLink: () => fault === 'link',
  });
  const fs = {
    constants: { O_RDONLY: 0, O_NOFOLLOW: 1 },
    lstatSync(path) { return info(path); },
    openSync(path) { paths.push(path); if (fault === 'missing') throw Error('missing');
      assert.ok([permitPath, fundingPath].includes(path)); const fd = opened.size + 1; opened.set(fd, path); return fd; },
    fstatSync(fd) { const result = info(opened.get(fd)); if (fault === 'inode') result.ino++; return result; },
    readSync(fd, buffer) { if (fault === 'read') throw Error('read');
      return Buffer.from(JSON.stringify(opened.get(fd) === permitPath ? permit : funding)).copy(buffer); },
    closeSync(fd) { closed.push(fd); },
    readFileSync(path) { assert.equal(path, '/proc/sys/kernel/random/boot_id'); return fault === 'boot' ? other : id; },
  };
  const read = vm.runInNewContext(`(${createOwnerStopReader.toString()})(${JSON.stringify(deployment)})`, {
    require: name => { assert.equal(name, 'node:fs'); return fs; }, Buffer,
    Date: { now: () => now }, process: { platform: 'linux', hrtime: { bigint: () => BigInt(mono) * 1000000n } },
  });
  return { read: (request = requestId) => read(request), opened, closed, paths,
    fault: v => { fault = v; }, at: (wall, clock = wall) => { now = wall; mono = clock; },
    permit: change => { permit = change(structuredClone(permit)); }, funding: change => { funding = change(structuredClone(funding)); } };
}

test('owner-stop consent is exact, read-only and bounded to its original five-minute interval', () => {
  const f = fixture(); assert.equal(f.read(), true); assert.equal(f.read('b'.repeat(64)), false);
  f.at(1299999); assert.equal(f.read(), true); f.at(1300000); assert.equal(f.read(), false);
  assert.equal(f.opened.size, f.closed.length);
  assert.ok(f.paths.every(path => path === permitPath || path === fundingPath));
});

test('consent cannot be lengthened, moved to another incarnation or revived by a backward clock', () => {
  const f = fixture(); assert.equal(f.read(), true);
  f.at(999000, 1300000); assert.equal(f.read(), false);
  const g = fixture(); assert.equal(g.read(), true);
  g.permit(v => ({ ...v, issuedAtUs: v.issuedAtUs + 1000, expiresAtUs: v.expiresAtUs + 1000 }));
  g.at(1000001); assert.equal(g.read(), false);
  const h = fixture(); assert.equal(h.read(), true);
  h.funding(v => ({ binding: { ...v.binding, cycleId: other } })); assert.equal(h.read(), false);
  h.permit(v => ({ ...v, binding: { ...v.binding, cycleId: other } })); assert.equal(h.read(), false);
});

test('untrusted local paths and unreadable or mismatched boot evidence never authorize immediate saving', () => {
  for (const fault of ['owner', 'parent-owner', 'write', 'hardlink', 'link', 'inode', 'missing', 'read', 'boot']) {
    const f = fixture(); f.fault(fault); assert.equal(f.read(), false, fault);
    assert.equal(f.opened.size, f.closed.length, fault);
  }
});

test('malformed, future, expired and foreign consent is rejected', () => {
  for (const change of [v => ({ ...v, extra: true }), v => ({ ...v, schemaVersion: true }),
    v => ({ ...v, expiresAtUs: v.expiresAtUs + 1 }), v => ({ ...v, issuedAtUs: v.issuedAtUs + 1 }),
    v => ({ ...v, expiresAtUs: v.issuedAtUs }), v => ({ ...v, issuedAtUs: '1000000000' }),
    v => ({ ...v, binding: { ...v.binding, userId: other } }),
    v => ({ ...v, binding: { ...v.binding, deploymentId: 'credits-new-azure:foreign' } })]) {
    const f = fixture(); f.permit(change); assert.equal(f.read(), false);
  }
});
