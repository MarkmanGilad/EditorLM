'use strict';
// Short-lived counterpart of desktop/test/native.mjs. This fixture is created
// inside the disconnected guest. Nothing here is linked into the application.
const http = require('node:http');
const {createReadStream} = require('node:fs');
const {once} = require('node:events');
const {createHash, generateKeyPairSync, randomBytes, randomUUID, sign} = require('node:crypto');
const {Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');

const code = () => randomBytes(32).toString('base64url');
const callback = 'editorlm://account/sign-in';
const hash = value => createHash('sha256').update(value).digest('base64url');

async function startLab({media, offer, leaseExpiry, installedKey}) {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({type:'spki', format:'pem'});
  const subject = randomUUID(), token = code(), onceCode = code(), ticket = code();
  const stats = {challenges:0, browserReturns:0, redemptions:0, entitlements:0,
    downloads:0, grants:0, disconnections:0, fixtureRejectedByInstalledKey:false};
  const blob = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
    offer.version + '/windows/' + offer.file + '?sp=r&sr=b&spr=https&sig=' + ticket;
  let challenge, origin;
  async function request(req, res) {
    const reply = (status, body) => {
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(body));
    };
    if (req.socket.remoteAddress !== '127.0.0.1' || 'http://' + req.headers.host !== origin)
      return reply(403, {});
    if (req.method === 'POST') {
      let source = '';
      for await (const bytes of req) {
        source += bytes;
        if (source.length > 4096) return reply(413, {});
      }
      const body = JSON.parse(source);
      if (req.url === '/api/desktop/start' && !challenge && body.callback_uri === callback &&
          /^[a-f0-9]{64}$/.test(body.state) && /^[\w-]{43}$/.test(body.challenge)) {
        challenge = {state:body.state, digest:body.challenge};
        ++stats.challenges;
        return reply(200, {url:origin + '/auth/connect?state=' + challenge.state});
      }
      if (req.url === '/api/desktop/redeem' && challenge && stats.browserReturns === 1 &&
          !stats.redemptions && body.state === challenge.state && body.code === onceCode &&
          typeof body.verifier === 'string' && hash(body.verifier) === challenge.digest) {
        ++stats.redemptions;
        return reply(200, {userId:subject,accessToken:token,refreshToken:code(),expiresIn:3600});
      }
      if (req.url === '/api/desktop/entitlement' && stats.redemptions === 1 &&
          req.headers.authorization === 'Bearer ' + token) {
        const iat = Math.floor(Date.now()/1000);
        const payload = Buffer.from(JSON.stringify({aud:'editorlm-desktop',sub:subject,iat,exp:iat+1800})).toString('base64url');
        const lease = {payload,signature:sign(null, Buffer.from(payload), pair.privateKey).toString('base64url'),
          releases:{windows:offer}};
        if (leaseExpiry(lease, installedKey, subject) || leaseExpiry(lease, publicKey, subject) <= Date.now())
          return reply(403, {});
        stats.fixtureRejectedByInstalledKey = true;
        ++stats.entitlements;
        return reply(200, lease);
      }
    } else if (req.method === 'GET') {
      if (challenge && !stats.browserReturns && req.url === '/auth/connect?state=' + challenge.state) {
        ++stats.browserReturns;
        // A single synthetic callback, rendered by the isolated QA browser.
        // No form, script, login, personal data, email or external navigation.
        const result = callback + '?state=' + challenge.state + '&code=' + onceCode;
        res.writeHead(200, {'Content-Type':'text/html', 'Content-Security-Policy':"default-src 'none'",
          'Cache-Control':'no-store'});
        return res.end('<!doctype html><output id="result">' + result.replace('&','&amp;') + '</output>');
      }
      if (req.url === offer.path && stats.entitlements && req.headers.authorization === 'Bearer ' + token) {
        ++stats.grants;
        res.writeHead(303, {Location:blob});
        return res.end();
      }
      if (req.url === '/fixture/' + ticket && stats.grants === stats.downloads + 1 &&
          !req.headers.authorization && !req.headers.range && stats.downloads < 3) {
        const number = ++stats.downloads;
        res.writeHead(200, {'Content-Length':offer.bytes, 'Content-Type':'application/octet-stream'});
        if (number === 1) {
          // Deliberately leave the first transfer open until the progress UI cancels it.
          res.on('close', () => { if (!res.writableFinished) ++stats.disconnections; });
          createReadStream(media, {end:Math.min(1024*1024, offer.bytes-1)-1}).pipe(res, {end:false});
          return;
        }
        const record = {complete:false,bytes:0};
        stats[number === 2 ? 'corruption' : 'verifiedStream'] = record;
        const fingerprint = createHash('sha256');
        let dirty = number === 2;
        // Corruption lives only in a streamed copy. Media on disk is immutable.
        const transform = new Transform({transform(bytes, enc, done) {
          if (dirty) { bytes[0] ^= 1; dirty = false; }
          fingerprint.update(bytes); record.bytes += bytes.length;
          done(null, bytes);
        }});
        await pipeline(createReadStream(media, {highWaterMark:1024*1024}), transform, res);
        record.sha256 = fingerprint.digest('hex');
        record.complete = res.writableFinished && record.bytes === offer.bytes;
        return;
      }
    }
    return reply(403, {});
  }
  const server = http.createServer((req,res) => request(req,res).catch(() => res.destroy()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return {deployment:{publicKey,origin},stats, close:async () => {
    const done = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await done;
  }};
}
function integrityRejected(stats,events,offer) {
  const bad = stats.corruption, ok = stats.verifiedStream;
  return Boolean(bad?.complete && ok?.complete && bad.bytes === offer.bytes && ok.bytes === offer.bytes &&
    /^[a-f0-9]{64}$/.test(bad.sha256) && bad.sha256 !== offer.sha256 && ok.sha256 === offer.sha256 &&
    events.some(row => row.event === 'checksum-rejected' && row.bytes === offer.bytes && row.expectedSha256 === offer.sha256));
}
module.exports = {startLab,integrityRejected};
