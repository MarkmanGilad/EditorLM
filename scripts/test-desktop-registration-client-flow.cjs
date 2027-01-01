'use strict';
// Runs only inside the private Auth/SMTP harness. Never print mail, callbacks or tokens.
const assert = require('node:assert/strict');
const offer = Object.freeze({
  version:'2.7.66', file:'EditorLM-Setup-2.7.66.exe', bytes:955735756,
  sha256:'c88d106f628607a83a3c18db3232fa32433bcbe62a22b22ba02bd4f52f497563',
  path:'/download?platform=windows', signatureStatus:'unsigned',
});
const expectedPath = '/desktop-installers/' + offer.version + '/windows/' + offer.file;

function receiveCode({message, target, count, previous, recipient, recipients}) {
  assert.ok(/^qa-[a-f0-9-]{36}@example\.invalid$/.test(target));
  assert.ok(count === previous + 1 && recipient === target && recipients === 1);
  const matches = [...message.matchAll(/>(\d{4}-\d{4})</g)];
  assert.ok(matches.length === 1 && !/\/verify\?|href\s*=/i.test(message));
  return matches[0][1];
}

function traceService(request,mark = () => {}) {
  let candidate;
  let leases = 0;
  let redirect;
  async function post(route, options) {
    assert.ok(['/api/desktop/start','/api/desktop/redeem','/api/desktop/entitlement'].includes(route));
    assert.ok(options.method === 'POST' && [undefined,'error','manual'].includes(options.redirect));
    const response = await request(route, options);
    if (route === '/api/desktop/entitlement') {
      assert.equal(response.status, 200);
      const {releases,components} = await response.clone().json();
      assert.deepEqual(components, {});
      assert.deepEqual(releases, {windows:offer});
      candidate = Object.freeze(releases.windows);
      leases++;
    }
    return response;
  }
  async function download(route, options) {
    mark('download-grant');
    assert.ok(!redirect && candidate && route === candidate.path && options.method === 'GET' && options.redirect === 'manual');
    const token = options.headers?.Authorization;
    assert.ok(/^Bearer \S+$/.test(token));
    const response = await request(route, {method:'GET', headers:{Authorization:token}, redirect:'manual'});
    assert.equal(response.status,303);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    // Inspect a mock storage Location without following it, even on error.
    const location = new URL(response.headers.get('location'));
    assert.ok(location.origin === 'https://editorlmpilotfilesilc.blob.core.windows.net' &&
      !location.username && !location.password && !location.hash && location.pathname === expectedPath &&
      location.search === '?sp=r&sr=b&spr=https&sig=local-test');
    redirect = {redirectStatus:response.status,storagePath:location.pathname,
      readOnly:location.searchParams.get('sp') === 'r',httpsOnly:location.searchParams.get('spr') === 'https'};
    mark('project-update');
    return response;
  }
  async function run(parameters, runClient) {
    assert.equal(leases,2); // PKCE return and profile reopen, both for this one account.
    const client = await runClient({...parameters, base:'2.7.65', offer:candidate, request:download, post});
    assert.ok(leases === 6 && redirect); // Each version checked on open, then again on the manual update command.
    return {client,delivery:{...redirect,offer:candidate}};
  }
  return {post,run,verifiedLeases:() => leases};
}
module.exports = {offer, expectedPath, traceService, receiveCode};
