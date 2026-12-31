'use strict';
// This receipt only correlates two independent lab runs. It grants no account,
// publisher approval, network connectivity, or permission to launch an installer.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');

function verifyRegistration(file, expectedSha256, revision) {
  if (!file && !expectedSha256) return {state:'missing'};
  const bad = {state:'invalid'};
  if (!file || !/^[0-9a-f]{64}$/i.test(expectedSha256) || !/^[0-9a-f]{40}$/i.test(revision)) return bad;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > 2048) return bad;
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== expectedSha256.toLowerCase()) return bad;
    const known = {
      schema:'editorlm.qa.desktop.registration.v1', revision, result:'passed', localOnly:true,
      registration:true, emailVerified:true, pkce:true, oneTimeRedeem:true, entitlement:true,
      callback:'editorlm://account/sign-in',
    };
    const source = bytes.toString('utf8');
    // Every accepted value is a boolean or a fixed ASCII literal. The normalized
    // roundtrip also rejects duplicate keys and escaped or hidden input fields.
    const actual = JSON.parse(source);
    if (!isDeepStrictEqual(known, actual) ||
        JSON.stringify(actual) !== source.replace(/[\t\n\r ]/g, '')) return bad;
    return {state:'verified-independent'};
  } catch { return bad; }
}

module.exports = {verifyRegistration};

if (require.main === module) {
  const {state} = verifyRegistration(...process.argv.slice(2));
  console.log(state);
  if (state !== 'verified-independent') process.exitCode = 1;
}
