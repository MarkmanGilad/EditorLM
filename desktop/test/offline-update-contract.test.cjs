'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, writeFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {verifyRegistration} = require('./offline-update-contract.cjs');

test('a registration receipt is optional independent evidence, strictly bound to the reviewed source', t => {
  const folder = mkdtempSync(join(tmpdir(), 'registration-receipt-'));
  t.after(() => rmSync(folder, {recursive:true, force:true}));
  const file = join(folder, 'registration-contract.json'), revision = 'a'.repeat(40);
  const hash = s => createHash('sha256').update(s).digest('hex');
  const data = {
    schema:'editorlm.qa.desktop.registration.v1', revision, result:'passed', localOnly:true,
    registration:true, emailVerified:true, pkce:true, oneTimeRedeem:true, entitlement:true,
    callback:'editorlm://account/sign-in',
  };
  const good = JSON.stringify(data, null, 2) + '\n';
  assert.deepEqual(verifyRegistration(), {state:'missing'});
  const invalid = {state:'invalid'};
  assert.deepEqual(verifyRegistration(file, hash(good), revision), invalid);
  writeFileSync(file, good);
  assert.deepEqual(verifyRegistration(file, hash(good), revision), {state:'verified-independent'});
  assert.deepEqual(verifyRegistration(file, undefined, revision), invalid);
  assert.deepEqual(verifyRegistration(file, hash('bad'), revision), invalid);
  assert.deepEqual(verifyRegistration(file, hash(good), 'b'.repeat(40)), invalid);
  for (const s of ['{', ' '.repeat(2049), good.replace('{','{"pkce":false,'), ...[
    {pkce:false}, {oneTimeRedeem:false}, {entitlement:false}, {localOnly:false},
    {result:'failed'}, {emailVerified:undefined}, {callback:'https://example.invalid'},
    {uri:'editorlm://account/sign-in'}, {email:'user@example.invalid'}, {token:'ignored'},
  ].map(changes => JSON.stringify({...data, ...changes}))]) {
    writeFileSync(file, s);
    assert.deepEqual(verifyRegistration(file, hash(s), revision), invalid);
  }
});
