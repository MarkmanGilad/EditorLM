'use strict';
// Owner-approved Desktop release sequence. This is client QA bookkeeping only.
const assert = require('node:assert/strict');
// 2.7 ended at the private 2.7.66 build. Do not infer a predecessor
// for patch zero or accept later planning numbers from that closed series.
const exceptions = new Map([['2.7.66','2.8.0']]);
function shift(version, delta) {
  const parts = typeof version==='string' && /^((?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))\.(0|[1-9]\d{0,3})$/.exec(version);
  assert.ok(parts && Number(parts[2]) <= 5535 && Number(parts[2])+delta >= 0);
  assert.ok(parts[1]!=='2.7' || Number(parts[2])<=66,'unsupported QA release');
  return parts[1]+'.'+(Number(parts[2])+delta);
}
function previousRelease(version) {
  for (const [before,after] of exceptions) if (version === after) return before;
  return shift(version,-1);
}
const nextRelease = version => exceptions.get(version) ?? shift(version,1);
const privateTarget = version => shift(version,60000);
// Explicit coverage of an installed public client is independent of the
// default predecessor graph. Never infer this selection from the target.
const directUpgrade = (base,target) => base==='2.7.65' && target==='2.8.0';
function pairVersions(current, forward, previousBase) {
  assert.equal(typeof forward,'boolean');
  if (previousBase!==undefined) {
    assert.ok(!forward && directUpgrade(previousBase,current),'unsupported direct QA pair');
    return {base:previousBase,target:current};
  }
  if (forward) return {base:current,target:privateTarget(current)};
  const base=previousRelease(current);
  assert.equal(nextRelease(base),current);
  return {base,target:current};
}
// The local worker receives the exact pair bound to both release receipts.
// Its selected base must govern the sign-in, reopen and offer checks alike.
function linkedVersions(current,env=process.env) {
  if (env.EDITORLM_TEST_LINKED_CLIENT!=='1') return undefined;
  const {base,target,forward}=JSON.parse(env.EDITORLM_TEST_CLIENT_INPUT);
  const expected=pairVersions(current,forward,directUpgrade(base,target)?base:undefined);
  assert.deepEqual({base,target},expected,'mismatched QA worker pair');
  return expected;
}
module.exports={nextRelease,previousRelease,privateTarget,pairVersions,directUpgrade,linkedVersions};
