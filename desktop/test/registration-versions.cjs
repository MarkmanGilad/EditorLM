'use strict';
// Owner-approved Desktop release sequence. This is client QA bookkeeping only.
const assert = require('node:assert/strict');
const exceptions = new Map([['2.7.66','2.7.70']]);
function shift(version, delta) {
  const parts = /^(\d+\.\d+)\.(0|[1-9]\d{0,3})$/.exec(version);
  assert.ok(parts && Number(parts[2]) <= 5535 && Number(parts[2])+delta >= 0);
  return parts[1]+'.'+(Number(parts[2])+delta);
}
function previousRelease(version) {
  for (const [before,after] of exceptions) if (version === after) return before;
  return shift(version,-1);
}
const nextRelease = version => exceptions.get(version) ?? shift(version,1);
const privateTarget = version => shift(version,60000);
function pairVersions(current, forward) {
  assert.equal(typeof forward,'boolean');
  if (forward) return {base:current,target:privateTarget(current)};
  const base=previousRelease(current);
  assert.equal(nextRelease(base),current);
  return {base,target:current};
}
module.exports={nextRelease, previousRelease, privateTarget, pairVersions};
