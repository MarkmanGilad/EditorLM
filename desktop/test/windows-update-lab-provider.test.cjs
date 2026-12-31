'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, createHash, generateKeyPairSync} = require('node:crypto');
const {startLab,integrityRejected} = require('./windows-update-lab-provider.cjs');
const {leaseExpiry} = require('../access/lease.cjs');

for (const truncated of [false,true]) test(truncated ?
  'a truncated corruption transfer cannot prove package integrity rejection' :
  'isolated provider rejects wrong proofs and replay, and streams only the three lab transfers', async t => {
  const bytes = randomBytes(128 * 1024), media = path.join(require('node:os').tmpdir(), 'fake-transfer-'+truncated+'.bin');
  fs.writeFileSync(media, bytes, {flag:'wx'});
  t.after(() => fs.unlinkSync(media));
  const installedKey = generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
  const offer = {bytes:bytes.length,version:'1.2.3',file:'sample',path:'/download?platform=windows'};
  const lab = await startLab({media,offer,leaseExpiry,installedKey});
  t.after(() => lab.close());
  const {origin} = lab.deployment;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const post = (route, body, token) => fetch(origin + '/api/desktop/' + route, {method:'POST',
    headers: token ? {authorization:'Bearer ' + token} : {}, body:JSON.stringify(body)});
  const state = randomBytes(32).toString('hex'), verifier = randomBytes(36).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = {state,challenge,callback_uri:'editorlm://account/sign-in'};
  assert.equal((await post('start', {...start, callback_uri:'https://example.invalid'})).status,403);
  const {url} = await (await post('start', start)).json();
  const code = /code=([\w-]{43})/.exec(await (await fetch(url)).text())[1];
  assert.equal((await fetch(url)).status,403);
  const proof = {code,state,verifier};
  assert.equal((await post('redeem', {...proof, verifier:'bad'})).status,403);
  const {accessToken} = await (await post('redeem', proof)).json();
  assert.equal((await post('redeem', proof)).status,403);
  assert.equal((await post('entitlement', {}, 'wrong')).status,403);
  const lease = await (await post('entitlement', {}, accessToken)).json();
  assert.deepEqual(lease.releases.windows, offer);
  assert.equal(lab.stats.fixtureRejectedByInstalledKey, true);
  for (const stage of ['abort','bad','ok']) {
    const redirect = await fetch(origin + offer.path, {redirect:'manual',headers:{authorization:'Bearer ' + accessToken}});
    assert.equal(redirect.status,303);
    const ticket = new URL(redirect.headers.get('location')).searchParams.get('sig');
    const local = origin + '/fixture/' + ticket;
    assert.equal((await fetch(local, {headers:{authorization:'Bearer forbidden'}})).status,403);
    if (stage==='bad' && truncated) fs.truncateSync(media,Math.floor(bytes.length/2));
    const response = await fetch(local);
    if (stage === 'abort') { await response.body.cancel();continue; }
    if (stage==='bad' && truncated) {
      // Deliberate short body. Do not wait for the keep-alive timeout.
      const reader = response.body.getReader();
      const {value} = await reader.read();
      assert(value.length < bytes.length);
      await reader.cancel();
      fs.writeFileSync(media,bytes);
      continue;
    }
    const content = Buffer.from(await response.arrayBuffer());
    assert.equal(content.length, bytes.length);
    assert.equal(content.equals(bytes), stage === 'ok');
  }
  for(let k=0;k<100 && !lab.stats.verifiedStream?.complete;k++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(lab.stats.disconnections,1);
  offer.sha256 = createHash('sha256').update(bytes).digest('hex');
  const events = [{event:'checksum-rejected',bytes:offer.bytes,expectedSha256:offer.sha256}];
  if(truncated) {
    assert.equal(lab.stats.corruption.complete,false);
    assert(lab.stats.corruption.bytes<offer.bytes);
  }
  assert.equal(integrityRejected(lab.stats,events,offer),!truncated);
  assert.equal(integrityRejected(lab.stats,[],offer),false);
  for (const change of [{complete:false},{bytes:offer.bytes-1},{sha256:offer.sha256}]) {
    assert.equal(integrityRejected({...lab.stats,corruption:{...lab.stats.corruption,...change}},events,offer),false);
  }
  assert.equal(lab.stats.redemptions,1);
  assert.equal(lab.stats.downloads,3);
  assert.deepEqual(fs.readFileSync(media), bytes);
});
