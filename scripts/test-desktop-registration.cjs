'use strict';
// Invoked only by the temporary localhost Auth harness. No real accounts,
// provider calls, storage credentials or external email are used.
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { leaseExpiry } = require('../desktop/access/lease.cjs');
const codeAddress = 'desktop-code@example.invalid';
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { updateStatus } = require('../desktop/access/update-status.cjs');
const { prepareInstaller } = require('../desktop/access/updates.cjs');
const target = 'https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/' +
  '1.0.0/windows/EditorLM-Setup-1.0.0.exe?sp=r&sr=b&spr=https&sig=local-test';
const payload = randomBytes(256 * 1024);

async function withInstaller(run) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'editorlm-signup-'));
  try {
    const catalog = path.join(folder, 'catalog.json');
    await fs.writeFile(catalog, JSON.stringify({ windows: { state: 'released', version: '1.0.0',
      file: 'EditorLM-Setup-1.0.0.exe', bytes: payload.length, signatureVerified: true,
      sha256: createHash('sha256').update(payload).digest('hex') } }), { flag: 'wx' });
    await run(catalog, folder);
  } finally { await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 }); }
}

async function transfer({ folder, website, release, access }) {
  const original = global.fetch, requests = [], events = [];
  let first, grants = 0;
  const server = http.createServer((req, response) => {
    const range = req.headers.range, offset = Number(range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
    requests.push({ range, credentials: Boolean(req.headers.authorization || req.headers.cookie) });
    if (!range) {
      first = response;
      response.writeHead(200, { 'content-length': payload.length });
      response.write(payload.subarray(0, 8192));
    } else {
      response.writeHead(206, { 'content-range': `bytes ${offset}-${payload.length - 1}/${payload.length}`,
        'content-length': payload.length - offset });
      response.end(payload.subarray(offset));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    // The account server is real. Only route the fixed synthetic blob to this listener.
    global.fetch = async (url, options) => {
      if (String(url) === website + release.path) {
        grants++;
        assert.equal(options.redirect, 'manual');
        return original(url, options);
      }
      assert.ok(String(url) === target && options.redirect === 'error');
      return original('http://127.0.0.1:' + server.address().port + '/installer', options);
    };
    const file = path.join(folder, 'download.bin');
    const options = { origin: website, access, route: release.path, signal: AbortSignal.timeout(15000),
      blobPath: release.version + '/windows/' + release.file, bytes: release.bytes, sha256: release.sha256,
      report: event => {
        events.push(event);
        // Close a real HTTP stream after the client has persisted its first bytes.
        if (first && event.bytes > 0) { first.destroy(); first = undefined; }
      } };
    await prepareInstaller(file, options);
    assert.ok(payload.equals(await fs.readFile(file)), 'received all fixture bytes in order');
    assert.equal(events.at(-1).phase, 'verified');
    const resumed = events.find(event => event.phase === 'retrying')?.bytes;
    assert.ok(resumed > 0 && resumed <= 8192);
    await prepareInstaller(file, options);
    assert.equal(events.at(-1).phase, 'verified');
    assert.equal(events.filter(event => event.phase === 'verified').length, 2);
    assert.equal(grants, 2, 'the second grant resumes the transfer and a valid local file needs no grant');
    assert.deepEqual(requests, [{ range: undefined, credentials: false },
      { range: 'bytes=' + resumed + '-', credentials: false }]);
    return { resumed, grants, storageRequests: requests.length,
      verifiedTransfers: events.filter(event => event.phase === 'verified').length };
  } finally {
    global.fetch = original;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

async function seedTrial(sql, admin) {
  const track = randomUUID(), plan = randomUUID();
  assert.match(admin, /^[0-9a-f-]{36}$/);
  // Same customer-hosted trial policy as verify-desktop-trial.py, with the
  // operator identity created by the synthetic GoTrue server in this run.
  await sql(`begin;
    update public.editorlm_accounts set status='active' where id='${admin}';
    insert into public.editorlm_admins(account_id) values ('${admin}');
    set local role authenticated;
    set local "request.jwt.claims"='${JSON.stringify({ sub: admin, role: 'authenticated', aal: 'aal2' })}';
    select public.admin_put_editorlm_track('${track}','Synthetic desktop',true,true,0,'${randomUUID()}','Trial track');
    select public.admin_put_editorlm_credit_rate('embedding','text-embedding-3-large','30',true,0,'${randomUUID()}','Trial prices');
    select public.admin_put_editorlm_credit_rate('ocr','azure-read','300',true,0,'${randomUUID()}','Trial prices');
    select public.admin_put_editorlm_credit_plan('${plan}','${track}','Desktop trial','trial','200',
      'month',1,array[]::text[],true,true,0,'${randomUUID()}','Synthetic trial','customer','',0);
    select public.admin_put_editorlm_desktop_trial('${plan}','200',true,'desktop-trial-terms-v1',
      'desktop-trial-privacy-v1',0,'${randomUUID()}','Synthetic desktop policy');
    commit;`);
}

async function testRegistration({ sql, check, origin, website, pkce, receivedMail, mailCount, publicKey, folder }) {
  assert.equal(new URL(website).hostname, '127.0.0.1');
  const request = (path, options = {}) => fetch(website + path, {
    redirect: 'manual', signal: AbortSignal.timeout(15000), ...options,
  });
  const page = (path, cookie = '') => request(path, { headers: { cookie } });
  const form = (path, cookie, values) => request(path, { method: 'POST',
    headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) });
  const post = (path, body) => request(path, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const field = (html, name) => {
    const value = html.match(new RegExp('name="' + name + '" value="([^"]+)"'))?.[1];
    assert.ok(value, 'expected ' + name + ' field');
    return value;
  };
  const sessionCookie = response => {
    const session = response.headers.getSetCookie().find(value => value.startsWith('__Host-editorlm-session='));
    assert.ok(session, 'browser session cookie issued');
    return session.split(';')[0];
  };
  const ledger = id => sql(`select count(*)||':'||coalesce(sum(delta_tokens),0) from public.credit_ledger where account_id='${id}'`);
  const measured = {};
  const singleMonthlyTrial = async id => {
    const [entries, units] = (await ledger(id)).split(':').map(Number);
    const allowance = Number(await sql(`select allowance_tokens from public.embedding_entitlements where account_id='${id}'`));
    const assignments = Number(await sql(`select count(*) from public.editorlm_plan_assignments where account_id='${id}'`));
    const months = Number(await sql(`select v.duration_count from public.editorlm_plan_assignments a
      join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision)
      join editorlm_private.desktop_trial_accounts d on (d.account_id,d.assignment_id)=(a.account_id,a.id)
      join auth.users u on u.id=a.account_id
      where a.account_id='${id}' and a.source='signup' and a.revoked_at is null
        and u.email_confirmed_at is not null and u.deleted_at is null
        and v.kind='trial' and v.duration_unit='month' and v.duration_count=1
        and a.starts_at<=now() and a.ends_at>now()
        and a.ends_at=((a.starts_at at time zone 'UTC') + interval '1 month') at time zone 'UTC'`));
    assert.deepEqual([entries, units, allowance, assignments, months], [1, 200000000, 200000000, 1, 1]);
    return { entries, units, allowance, assignments, months };
  };
  const download = '/download?platform=windows';
  const sendEmail = async path => {
    const start = await page(path);
    assert.equal(start.status, 303);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const csrf = field(await (await page('/auth/website', cookie)).text(), 'csrf');
    const previous = mailCount();
    const send = () => form('/auth/website/send', cookie, {
      csrf, email: codeAddress, group: '', 'cf-turnstile-response': 'local-human-fixture-' + randomUUID(),
    });
    let response = await send();
    if (path === '/sign-in' && response.status === 429) {
      const wait = Number(response.headers.get('retry-after'));
      assert.ok(Number.isInteger(wait) && wait > 0 && wait <= 60, 'a bounded email cooldown was provided');
      assert.equal(mailCount(), previous);
      assert.ok((await response.text()).includes('data-signin-countdown'));
      // Follow the actual service cooldown. Do not reset its clock or rate counters.
      await delay((wait + 1) * 1000);
      response = await send();
    }
    assert.equal(response.status, 303);
    const email = await receivedMail(previous);
    const code = email.match(/>(\d{4}-\d{4})</)?.[1];
    assert.ok(code && !/\/verify\?|href\s*=/i.test(email), 'shipped code-only template delivered');
    return { cookie, csrf, code, previous };
  };
  let userId, desktop, browser, release;
  await check('a fresh desktop registration resumes with one code and binds only the named window', async () => {
    measured.newAccount = (await sql(`select count(*) from auth.users where email='${codeAddress}'`)) === '0';
    assert.equal(measured.newAccount, true);
    const { cookie, csrf, code, previous } = await sendEmail('/register');
    userId = await sql(`select id from auth.users where email='${codeAddress}'`);
    assert.match(userId, /^[0-9a-f-]{36}$/);
    assert.equal(await ledger(userId), '0:0');
    const proof = pkce(), state = randomBytes(32).toString('hex');
    const nativeStart = await post('/api/desktop/start', { state, challenge: proof.challenge,
      locale: 'en', callback_uri: 'editorlm://account/sign-in' });
    assert.equal(nativeStart.status, 200);
    const link = new URL((await nativeStart.json()).url);
    const bound = await page(link.pathname + link.search, cookie);
    assert.equal(bound.status, 303);
    const candidate = bound.headers.get('set-cookie').split(';')[0];
    const both = cookie + '; ' + candidate;
    const view = await page('/auth/connect/view', both);
    assert.equal(view.status, 303);
    assert.equal(view.headers.get('location'), '/auth/website');
    const pending = await (await page('/auth/website', both)).text();
    assert.ok(pending.includes(state.slice(0, 8).toUpperCase()), 'pending form names the new window');
    // A stale tab cannot use the code to approve a window it did not name.
    assert.equal((await form('/auth/website/code', both, { csrf, code })).status, 400);
    const accepted = await form('/auth/website/code', both, { csrf, code, connect: field(pending, 'connect') });
    measured.emailAccepted = accepted.status;
    assert.equal(measured.emailAccepted, 303);
    assert.equal(accepted.headers.get('location'), '/register/trial');
    assert.equal(await ledger(userId), '0:0');
    browser = sessionCookie(accepted);
    const locked = await page(download, browser);
    assert.equal(locked.status, 303);
    assert.equal(locked.headers.get('location'), '/register/trial');
    const session = browser + '; ' + candidate;
    const trial = await (await page('/register/trial', session)).text();
    const consent = { csrf: field(trial, 'csrf'), review_id: field(trial, 'review_id'),
      connect: field(trial, 'connect'), selection: 'default', consent: 'yes' };
    const activated = await form('/register/trial', session, consent);
    assert.equal(activated.status, 303);
    const handoff = new URL(activated.headers.get('location'), origin);
    assert.equal(handoff.pathname + handoff.search, '/auth/connect/complete?client=editorlm');
    const native = new URL(decodeURIComponent(handoff.hash.slice(1)));
    assert.deepEqual([native.protocol, native.host, native.pathname], ['editorlm:', 'account', '/sign-in']);
    measured.callback = native.protocol + '//' + native.host + native.pathname;
    measured.stateMatched = native.searchParams.get('state') === state;
    assert.equal(measured.stateMatched, true);
    const exchange = { state, verifier: proof.verifier, code: native.searchParams.get('code') };
    measured.wrongVerifier = (await post('/api/desktop/redeem', { ...exchange, verifier: pkce().verifier })).status;
    assert.equal(measured.wrongVerifier, 410);
    const redeemed = await post('/api/desktop/redeem', exchange);
    measured.redeemed = redeemed.status;
    assert.equal(measured.redeemed, 200);
    desktop = await redeemed.json();
    assert.equal(desktop.userId, userId);
    measured.replayed = (await post('/api/desktop/redeem', exchange)).status;
    assert.equal(measured.replayed, 410);
    measured.initial = await singleMonthlyTrial(userId);
    await form('/register/trial', session, consent);
    measured.repeatedConsent = await singleMonthlyTrial(userId);
    measured.registrationEmails = mailCount() - previous;
    assert.equal(measured.registrationEmails, 1);
  });
  await check('trial grants a valid desktop lease and browser and native installer redirects, with fixture storage', async () => {
    const headers = { authorization: 'Bearer ' + desktop.accessToken };
    const entitlement = await request('/api/desktop/entitlement', { method: 'POST', headers });
    assert.equal(entitlement.status, 200);
    const lease = await entitlement.json();
    measured.signedLeaseValid = leaseExpiry(lease, publicKey, userId) > Date.now();
    assert.equal(measured.signedLeaseValid, true);
    assert.equal(leaseExpiry(lease, publicKey, randomUUID()), 0);
    release = lease.releases.windows;
    assert.equal(updateStatus({ base: '0.9.0', release, platform: 'windows' }).availableVersion, '1.0.0');
    const anonymous = await page(download);
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.get('location'), '/sign-in');
    for (const response of [await page(download, browser), await request(download, { headers })]) {
      assert.equal(response.status, 303);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.ok(response.headers.get('location') === target, 'only the fixture storage URL is issued');
    }
    assert.equal(await ledger(userId), '1:200000000');
  });

  await check('the desktop downloader renews its grant and resumes a broken local HTTP transfer', async () => {
    measured.download = await transfer({ folder, website, release, access: desktop.accessToken });
  });

  await check('the returning user can sign in by code once without receiving another trial', async () => {
    const { cookie, csrf, code, previous } = await sendEmail('/sign-in');
    const fields = { csrf, code: code.replace('-', '') };
    const result = await form('/auth/website/code', cookie, fields);
    assert.equal(result.status, 303);
    const session = sessionCookie(result);
    assert.equal((await form('/auth/website/code', cookie, fields)).status, 410);
    const grant = await page(download, session);
    assert.equal(grant.status, 303);
    assert.ok(grant.headers.get('location') === target, 'returning member can access the installer');
    measured.returningUser = await singleMonthlyTrial(userId);
    measured.returnEmails = mailCount() - previous;
    assert.equal(measured.returnEmails, 1);
  });
  // Only allowlisted public measurements. No addresses, codes, cookies or tokens.
  console.log('editorlm-auth-qa-v1 ' + JSON.stringify(measured));
}

module.exports = { seedTrial, testRegistration, withInstaller };
