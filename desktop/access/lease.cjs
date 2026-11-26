const { createPublicKey, verify } = require('node:crypto');

function leaseExpiry(lease, publicKey, user, now = Date.now()) {
  if (!lease || typeof lease.payload !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(lease.payload)
    || typeof lease.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(lease.signature)) return 0;
  try {
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(lease.payload), key, Buffer.from(lease.signature, 'base64url'))) return 0;
    const claims = JSON.parse(Buffer.from(lease.payload, 'base64url').toString());
    if (claims.aud !== 'editorlm-desktop' || !user || claims.sub !== user
      || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)
      || claims.iat * 1000 > now + 30000 || claims.exp * 1000 <= now
      || claims.exp <= claims.iat || claims.exp - claims.iat > 72 * 3600) return 0;
    return claims.exp * 1000;
  } catch { return 0; }
}
function renewalDelay(remaining) {
  // Leave time for both token rotation and entitlement verification. A cached
  // lease on an unavailable service must not cause a tight retry loop.
  const delay = Math.min(30 * 60000, Math.max(30000, remaining - 60000));
  return delay < remaining ? delay : undefined;
}

module.exports = { leaseExpiry, renewalDelay };
