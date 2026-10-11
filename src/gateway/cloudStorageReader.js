'use strict';

/** Metadata and statfs only: never traverse documents or read source content.
 * @param {string} expectedDeployment
 */
function createStorageReader(expectedDeployment) {
  let sequence = 0, fingerprint, bindingKey, lastMono, effectiveTime;
  return () => {
    try {
      if (process.platform !== 'linux') return { state: 'unknown' };
      const fs = require('node:fs');
      const check = value => { if (!value) throw Error('cloud_storage_invalid'); };
      const integer = value => Number.isSafeInteger(value) && value >= 0;
      const positive = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
      const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
      const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).sort().join() === expected;
      const directory = path => {
        const info = fs.lstatSync(path);
        check(info.isDirectory() && !info.isSymbolicLink() && info.uid === 0 && (info.mode & 0o022) === 0);
      };
      const read = path => {
        let parent = '';
        for (const part of path.split('/').filter(Boolean).slice(0, -1)) { parent += '/' + part; directory(parent); }
        const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
          const info = fs.fstatSync(fd), named = fs.lstatSync(path);
          check(info.isFile() && named.isFile() && !named.isSymbolicLink() && info.uid === 0 && info.nlink === 1
            && (info.mode & 0o022) === 0 && integer(info.size) && info.size <= 8192 && info.dev === named.dev && info.ino === named.ino);
          const buffer = Buffer.alloc(8193), length = fs.readSync(fd, buffer, 0, buffer.length, 0);
          check(integer(length) && length <= 8192 && length === info.size);
          return JSON.parse(buffer.subarray(0, length).toString('utf8'));
        } finally { fs.closeSync(fd); }
      };
      const value = read('/run/editorlm-storage/state.json'), funding = read('/run/editorlm-funding/state.json');
      check(keys(value, 'device,expiresAtUs,observedAtUs,quotaBytes,request'));
      const request = value.request;
      check(keys(request, 'binding,diskBinding,policy,schemaVersion,sequence') && request.schemaVersion === 1
        && integer(request.sequence) && request.sequence > 0);
      const binding = request.binding, policy = request.policy, disk = request.diskBinding;
      check(keys(binding, 'activationId,bootId,cycleId,deploymentId,generation,instanceId,userId,workspaceId')
        && binding.deploymentId === expectedDeployment && integer(binding.generation) && binding.generation > 0
        && ['activationId', 'bootId', 'cycleId', 'instanceId', 'userId', 'workspaceId'].every(key => uuid(binding[key]))
        && funding && funding.schemaVersion === 1 && funding.binding
        && Object.keys(binding).every(key => funding.binding[key] === binding[key]));
      check(keys(policy, 'account_id,assignment_id,binding_revision,controller_id,instance_id,observed_at,plan_id,plan_revision,quota_gib,registered_disk_gib,warnings,workspace_id')
        && ['account_id', 'assignment_id', 'controller_id', 'instance_id', 'plan_id', 'workspace_id'].every(key => uuid(policy[key]))
        && ['binding_revision', 'plan_revision', 'quota_gib', 'registered_disk_gib'].every(key => positive(policy[key]))
        && policy.account_id === binding.userId && policy.workspace_id === binding.workspaceId && policy.instance_id === binding.instanceId);
      const warnings=policy.warnings;
      check(keys(warnings,'final_percent,first_percent,revision') && positive(warnings.revision)
        && Number.isInteger(warnings.first_percent) && Number.isInteger(warnings.final_percent)
        && warnings.first_percent>0 && warnings.first_percent<warnings.final_percent && warnings.final_percent<100);
      check(keys(disk, 'diskId,diskUniqueId,filesystemUuid,userId,workspaceId')
        && ['diskUniqueId', 'filesystemUuid', 'userId', 'workspaceId'].every(key => uuid(disk[key]))
        && disk.userId === binding.userId && disk.workspaceId === binding.workspaceId
        && typeof disk.diskId === 'string' && disk.diskId.startsWith('/subscriptions/'));
      check(typeof value.device === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value.device)
        && value.quotaBytes === (BigInt(policy.quota_gib) * 1073741824n).toString()
        && integer(value.observedAtUs) && integer(value.expiresAtUs)
        && integer(funding.graceUntilUs) && value.observedAtUs < value.expiresAtUs
        && value.expiresAtUs <= funding.graceUntilUs
        && typeof policy.observed_at === 'string' && policy.observed_at.length <= 40
        && Math.floor(value.observedAtUs / 1000) === Date.parse(policy.observed_at));
      check(fs.readFileSync('/proc/sys/kernel/random/boot_id', 'ascii').trim() === binding.bootId);
      const body = JSON.stringify(value), nextBinding = JSON.stringify(binding);
      check(request.sequence >= sequence && (request.sequence !== sequence || body === fingerprint)
        && (bindingKey === undefined || bindingKey === nextBinding));
      const wall = Date.now() * 1000, mono = Number(process.hrtime.bigint() / 1000n);
      check(integer(wall) && integer(mono) && (lastMono === undefined || mono >= lastMono));
      effectiveTime = lastMono === undefined ? wall : Math.max(wall, effectiveTime + mono - lastMono);
      check(integer(effectiveTime));
      lastMono = mono; sequence = request.sequence; fingerprint = body; bindingKey = nextBinding;
      check(value.observedAtUs <= effectiveTime && effectiveTime < value.expiresAtUs);
      directory('/srv'); directory('/srv/editorlm');
      const mount = fs.lstatSync('/srv/editorlm', { bigint: true });
      check(mount.dev.toString() === value.device);
      const volume = fs.statfsSync('/srv/editorlm', { bigint: true });
      check([volume.bsize, volume.blocks, volume.bfree].every(v => typeof v === 'bigint')
        && volume.bsize > 0n && volume.blocks > 0n && volume.bfree >= 0n && volume.bfree <= volume.blocks
        && fs.lstatSync('/srv/editorlm', { bigint: true }).dev === mount.dev);
      const used = (volume.blocks - volume.bfree) * volume.bsize, quota = BigInt(value.quotaBytes);
      return { state: used < quota ? 'available' : 'full', usedBytes: used.toString(), quotaBytes: quota.toString(),
        warningScope:JSON.stringify([expectedDeployment,binding.userId,binding.workspaceId,disk.diskUniqueId]),
        warningPolicy:{revision:warnings.revision,firstPercent:warnings.first_percent,finalPercent:warnings.final_percent} };
    } catch { return { state: 'unknown' }; }
  };
}

module.exports = { createStorageReader };
