'use strict';

// A root-published, short-lived consent receipt. This grants only permission
// to bypass the inactivity timer; saving and all work checks still apply.
function createOwnerStopReader(expectedDeployment) {
  let lastMono, effectiveTime, bindingKey, lastId, fingerprint;
  return requestId => {
    try {
      if (process.platform !== 'linux' || typeof requestId !== 'string' || !/^[a-f0-9]{64}$/.test(requestId)) return false;
      const fs = require('node:fs');
      const check = value => { if (!value) throw Error('cloud_owner_stop_unavailable'); };
      const integer = value => Number.isSafeInteger(value) && value >= 0;
      const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
      const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).sort().join() === expected;
      const read = path => {
        const parts = path.split('/').filter(Boolean); let parent = '';
        for (const part of parts.slice(0, -1)) {
          parent += '/' + part;
          const info = fs.lstatSync(parent);
          check(info.isDirectory() && !info.isSymbolicLink() && info.uid === 0 && (info.mode & 0o022) === 0);
        }
        const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
          const info = fs.fstatSync(fd), named = fs.lstatSync(path);
          check(info.isFile() && named.isFile() && !named.isSymbolicLink() && info.uid === 0
            && info.nlink === 1 && (info.mode & 0o022) === 0 && integer(info.size) && info.size <= 8192
            && info.dev === named.dev && info.ino === named.ino);
          const buffer = Buffer.alloc(8193), length = fs.readSync(fd, buffer, 0, buffer.length, 0);
          check(integer(length) && length <= 8192 && length === info.size);
          return JSON.parse(buffer.subarray(0, length).toString('utf8'));
        } finally { fs.closeSync(fd); }
      };
      const value = read('/run/editorlm-owner-stop/permit.json');
      check(keys(value, 'binding,expiresAtUs,issuedAtUs,requestId,schemaVersion') && value.schemaVersion === 1
        && value.requestId === requestId && integer(value.issuedAtUs) && integer(value.expiresAtUs)
        && value.expiresAtUs > value.issuedAtUs && value.expiresAtUs - value.issuedAtUs <= 300000000);
      const binding = value.binding;
      check(keys(binding, 'activationId,bootId,cycleId,deploymentId,generation,instanceId,userId,workspaceId')
        && typeof expectedDeployment === 'string' && expectedDeployment.startsWith('credits-new-azure:')
        && binding.deploymentId === expectedDeployment && integer(binding.generation) && binding.generation > 0
        && ['activationId', 'bootId', 'cycleId', 'instanceId', 'userId', 'workspaceId'].every(key => uuid(binding[key])));
      // Funding is read only for current incarnation identity, never changed or
      // interpreted as a denial of funds to manufacture permission to stop.
      const current = read('/run/editorlm-funding/state.json').binding;
      check(keys(current, Object.keys(binding).sort().join())
        && Object.keys(binding).every(key => current[key] === binding[key]));
      check(fs.readFileSync('/proc/sys/kernel/random/boot_id', 'ascii').trim() === binding.bootId);
      const nextBinding = JSON.stringify(Object.keys(binding).sort().map(key => [key, binding[key]]));
      const body = JSON.stringify([nextBinding, value.requestId, value.issuedAtUs, value.expiresAtUs]);
      check((bindingKey === undefined || bindingKey === nextBinding) && (lastId !== requestId || fingerprint === body));
      const wall = Date.now() * 1000, mono = Number(process.hrtime.bigint() / 1000n);
      check(integer(wall) && integer(mono) && (lastMono === undefined || mono >= lastMono));
      effectiveTime = lastMono === undefined ? wall : Math.max(wall, effectiveTime + mono - lastMono);
      check(integer(effectiveTime));
      lastMono = mono; bindingKey = nextBinding; lastId = requestId; fingerprint = body;
      return value.issuedAtUs <= effectiveTime && effectiveTime < value.expiresAtUs;
    } catch { return false; }
  };
}

module.exports = { createOwnerStopReader };
