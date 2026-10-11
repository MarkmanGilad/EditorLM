'use strict';

// One synchronous, metadata-only reader for native admission boundaries.
// It never cancels a turn, reads a project or contacts a service. Keep this
// factory self-contained so pinned native bundles can embed the tested body.
/** @param {string | undefined} [expectedDeployment] */
function createReader(expectedDeployment) {
  let sequence = 0, fingerprint, bindingKey, lastMono, effectiveTime;
  const unknown = () => ({ state: 'unknown' });
  return () => {
    try {
      if (process.platform !== 'linux') return unknown();
      const fs = require('node:fs');
      const check = value => { if (!value) throw Error('cloud_funding_invalid'); };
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
          const buffer = Buffer.alloc(8193);
          const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
          check(integer(length) && length <= 8192 && length === info.size);
          return JSON.parse(buffer.subarray(0, length).toString('utf8'));
        } finally { fs.closeSync(fd); }
      };
      const configuration = read('/etc/editorlm/service-deployment.json');
      const target = configuration.accountDeployment;
      check(target && typeof target.projectRef === 'string' && /^[a-z0-9]{20}$/.test(target.projectRef)
        && typeof target.origin === 'string' && /^https:\/\/[^/\s]+$/.test(target.origin));
      const deploymentId = 'credits-new-azure:' + target.projectRef + ':' + target.origin;
      check(expectedDeployment === undefined || expectedDeployment === deploymentId);
      const value = read('/run/editorlm-funding/state.json');
      check(keys(value, 'binding,coveredUntilUs,drain,graceUntilUs,observedAtUs,reason,schemaVersion,sequence')
        && value.schemaVersion === 1 && integer(value.sequence) && value.sequence > 0 && typeof value.drain === 'boolean'
        && [null, 'funding_denied', 'account_service_unavailable'].includes(value.reason)
        && value.drain === (value.reason !== null)
        && [value.observedAtUs, value.coveredUntilUs, value.graceUntilUs].every(integer)
        && value.coveredUntilUs > 0 && value.graceUntilUs >= value.coveredUntilUs
        && (value.drain || value.observedAtUs < value.graceUntilUs));
      const binding = value.binding;
      check(keys(binding, 'activationId,bootId,cycleId,deploymentId,generation,instanceId,userId,workspaceId')
        && binding.deploymentId === deploymentId && integer(binding.generation) && binding.generation > 0
        && ['activationId', 'bootId', 'cycleId', 'instanceId', 'userId', 'workspaceId'].every(key => uuid(binding[key])));
      const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'ascii').trim();
      check(uuid(boot) && boot === binding.bootId);
      const body = JSON.stringify(value), nextBinding = JSON.stringify(binding);
      check(value.sequence >= sequence && (value.sequence !== sequence || body === fingerprint)
        && (bindingKey === undefined || bindingKey === nextBinding));
      const wall = Date.now() * 1000, mono = Number(process.hrtime.bigint() / 1000n);
      check(integer(wall) && integer(mono) && (lastMono === undefined || mono >= lastMono));
      // Moving the wall clock backward must not buy more paid/grace time.
      effectiveTime = lastMono === undefined ? wall : Math.max(wall, effectiveTime + mono - lastMono);
      check(integer(effectiveTime));
      lastMono = mono; sequence = value.sequence; fingerprint = body; bindingKey = nextBinding;
      if (effectiveTime < value.observedAtUs) return unknown();
      const state = value.drain || effectiveTime >= value.graceUntilUs ? 'draining'
        : effectiveTime < value.coveredUntilUs ? 'funded' : 'grace';
      return { state, ...(state === 'draining' ? { reason: value.reason ?? 'account_service_unavailable' } : {}) };
    } catch { return unknown(); }
  };
}

module.exports = { createReader };
