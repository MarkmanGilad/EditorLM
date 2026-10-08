'use strict';
// Verification only. Signing keys are never loaded by the installer.
const crypto = require('node:crypto');
function verify(request) {
  if (typeof request.publicKey !== 'string' || request.publicKey.length > 4096 ||
      typeof request.payload !== 'string' || typeof request.signature !== 'string') return false;
  const key = crypto.createPublicKey(request.publicKey);
  const payload = Buffer.from(request.payload, 'base64');
  const signature = Buffer.from(request.signature, 'base64');
  if (payload.length > 2 * 1024 * 1024 || signature.length !== 64) return false;
  const algorithm = request.algorithm || 'Ed25519';
  if (algorithm === 'Ed25519') return key.asymmetricKeyType === 'ed25519' && crypto.verify(null, payload, key, signature);
  if (algorithm === 'ES256') return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
    crypto.verify('sha256', payload, { key, dsaEncoding: 'ieee-p1363' }, signature);
  return false;
}
module.exports = { verify };
if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
    if (input.length > 3 * 1024 * 1024) { process.exitCode = 1; process.stdin.destroy(); }
  });
  process.stdin.on('end', () => {
    try { if (!verify(JSON.parse(input))) process.exitCode = 1; }
    catch { process.exitCode = 1; }
  });
}