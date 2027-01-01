'use strict';
// Only the test-accounts-auth.cjs sandbox calls this. All data is synthetic.
// Browser <form> events stay offline. The service's existing test transport
// handles actual loopback POSTs and its own in-memory __Host cookie jars.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createInterface } = require('node:readline');
const { createWriteStream } = require('node:fs');
const { controller, profile } = require('./test-desktop-registration-controller.cjs');

const codes = '/auth/website/code', mail = '/auth/website/send', resend = '/auth/website/resend', trial = '/register/trial';
const responseField = () => ({ 'cf-turnstile-response': 'local-human-fixture-' + randomUUID() });
const address = () => 'qa-' + randomUUID() + '@example.invalid';
const location = response => response.headers.get('location');
function redirected(response, target) {
  assert.equal(response.status, 303);
  assert.ok(location(response) === target, 'unexpected destination');
}
function cookie(response, name) {
  const selected = response.headers.getSetCookie().filter(header => header.startsWith(name + '='));
  assert.equal(selected.length, 1);
  for (const attr of ['; Secure', '; HttpOnly', '; Path=/']) assert.ok(selected[0].includes(attr));
  return selected[0].split(';')[0];
}
async function enroll({sql, check, origin, website, receivedMail, mailCount, recipient, publicKey, linkedClient, recipientCount}) {
  assert.match(website, /^http:\/\/127\.0\.0\.1:\d{4,5}$/);
  assert.equal(origin, 'https://editorlm.com'); // Existing fixture's origin metadata. Never a network destination.
  const outputFd = Number(process.env.EDITORLM_TEST_FORM_FD);
  assert.ok(Number.isSafeInteger(outputFd) && outputFd >= 3);
  const pipe = createWriteStream(null, {fd:outputFd, autoClose:false});
  const lines = createInterface({input:process.stdin, terminal:false});
  const responses = lines[Symbol.asyncIterator]();
  async function render(body) {
    pipe.write(JSON.stringify({browser:body}) + '\n');
    const reply = await responses.next();
    assert.ok(!reply.done && reply.value.length < 4096);
    const result = JSON.parse(reply.value);
    assert.equal(result.ok, true);
    return result.fields;
  }
  const request = (route, options = {}) => {
    assert.ok(/^\/(?!\/)/.test(route) && new URL(website + route).origin === website);
    return fetch(website + route, {redirect:'manual', signal:AbortSignal.timeout(15000), ...options});
  };
  const page = (route, cookie) => request(route, {headers:{cookie}});
  const form = (route, cookie, fields) => request(route, {method:'POST',
    headers:{origin, cookie, 'content-type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(fields)});
  const linked = linkedClient && require('./test-desktop-registration-client-flow.cjs');
  const mark = step => { if (linked) console.log('editorlm-qa-step ' + step); };
  const inputs = linked && JSON.parse(process.env.EDITORLM_TEST_CLIENT_INPUT);
  const service = linked && linked.traceService(request,inputs,mark);
  const post = linked ? service.post : (route, options) => request(route, options);
  const receipts = [];
  const js = await request('/assets/email-code.js');
  assert.equal(js.status, 200);
  const scriptHash = createHash('sha256').update(await js.text()).digest('hex');
  const display = async (jar, action, value = '') => {
    const view = await page(action === trial ? trial : '/auth/website', jar);
    assert.equal(view.status, 200);
    return render({action, html:await view.text(), value, scriptHash});
  };
  const trialJs = await request('/assets/email-code.js?desktop-trial=1');
  assert.equal(trialJs.status,200);
  assert.equal(createHash('sha256').update(await trialJs.text()).digest('hex'),scriptHash);
  const measures = {};
  const secondary = address(), primary = address();
  const id = async email => {
    assert.ok([secondary,primary].includes(email));
    const found = await sql("select id from auth.users where email='" + email + "'");
    assert.match(found, /^[a-f0-9-]{36}$/);
    return found;
  };
  const ledger = user => sql("select count(*)||':'||coalesce(sum(delta_tokens),0) from public.credit_ledger where account_id='" + user + "'");
  const active = async user => {
    const result = await sql("select count(*) from public.editorlm_plan_assignments a " +
      "join public.editorlm_plan_versions v on (v.plan_id,v.revision)=(a.plan_id,a.plan_revision) " +
      "join editorlm_private.desktop_trial_accounts d on (d.account_id,d.assignment_id)=(a.account_id,a.id) " +
      "join auth.users u on u.id=a.account_id join public.embedding_entitlements e on e.account_id=a.account_id " +
      "where a.account_id='" + user + "' and a.source='signup' and a.revoked_at is null and e.allowance_tokens=200000000 " +
      "and u.email_confirmed_at is not null and u.deleted_at is null and v.kind='trial' and v.duration_unit='month' " +
      "and v.duration_count=1 and a.starts_at<=now() and a.ends_at>now() " +
      "and a.ends_at=((a.starts_at at time zone 'UTC') + interval '1 month') at time zone 'UTC'");
    assert.equal(result, '1');
    assert.equal(await ledger(user), '1:200000000');
    const count = Number(await sql("select count(*) from public.editorlm_plan_assignments where account_id='" + user + "'"));
    assert.equal(count, 1);
    return count;
  };
  async function deliver(previous, target, phase) {
    const message = await receivedMail(previous);
    if (linked) {
      assert.equal(receipts.length, previous);
      assert.ok(target === primary || target === secondary);
      const count = mailCount(), recipients = recipientCount(previous);
      const code = linked.receiveCode({message, target, count, previous, recipient:recipient(previous), recipients});
      receipts.push({phase, recipient:target === primary ? 'desktop' : 'expiry',
        newMessages:count - previous, recipients, matched:recipient(previous) === target});
      return code;
    }
    assert.ok(mailCount() === previous + 1 && recipient(previous) === target);
    const code = message.match(/>(\d{4}-\d{4})</)?.[1];
    assert.ok(code && !/\/verify\?|href\s*=/i.test(message));
    return code;
  }
  async function send(target, start, connection = '', phase = 'signup') {
    mark('email-form');
    const first = await page(start, connection);
    redirected(first, '/auth/website');
    const jar = [connection, cookie(first, '__Host-editorlm-signin')].filter(Boolean).join('; ');
    const fields = await display(jar, mail, target);
    assert.ok(fields.email === target && fields.csrf && fields.group === '');
    const previous = mailCount();
    mark('smtp');
    const response = await form(mail, jar, {...fields, ...responseField()});
    redirected(response, '/auth/website');
    return {jar, code:await deliver(previous,target,phase), csrf:fields.csrf};
  }
  const noSession = response => assert.ok(!response.headers.getSetCookie().some(row => row.startsWith('__Host-editorlm-session=')));
  async function invalid(session, code) {
    const fields = await display(session.jar, codes, code);
    assert.ok(fields.code === code && fields.connect && fields.csrf === session.csrf);
    const response = await form(codes, session.jar, fields);
    redirected(response, '/auth/website?notice=code_invalid');
    noSession(response);
    return response.status;
  }
  async function bind(gate) {
    mark('sign-in');
    const link = new URL(await gate.begin());
    assert.ok(link.origin === origin && link.pathname === '/auth/connect');
    const bound = await page(link.pathname + link.search, '');
    redirected(bound, '/auth/connect/view');
    const connection = cookie(bound, '__Host-editorlm-connect');
    const screen = await page('/auth/connect/view', connection);
    assert.equal(screen.status, 303);
    assert.match(location(screen), /^\/sign-in\?locale=(en|he)$/);
    return {connection, path:location(screen), state:link.searchParams.get('state')};
  }
  async function accept(gate, preflight, response, account) {
    assert.equal(response.status, 303);
    mark('desktop-return');
    const link = new URL(location(response), origin);
    assert.ok(link.origin === origin && link.pathname + link.search === '/auth/connect/complete?client=editorlm');
    const uri = new URL(decodeURIComponent(link.hash.slice(1)));
    const prefix = uri.protocol + '//' + uri.host + uri.pathname;
    assert.equal(prefix, 'editorlm://account/sign-in');
    assert.ok(uri.searchParams.get('state') === preflight.state);
    const wrong = new URL(uri);
    wrong.searchParams.set('state', (preflight.state[0] === 'a' ? 'b' : 'a') + preflight.state.slice(1));
    gate.deliver(wrong.href);
    await delay(25);
    assert.deepEqual(gate.calls, ['start']);
    gate.deliver(uri.href);
    gate.deliver(uri.href);
    const exchange = await gate.verify(account);
    assert.deepEqual(gate.calls, ['start', 'redeem', 'entitlement']);
    assert.equal(gate.opened.length, 1);
    const replay = await post('/api/desktop/redeem', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(exchange)});
    assert.equal(replay.status, 410);
    return {callback:prefix, wrongWindowIgnored:true, requests:gate.calls, replay:replay.status};
  }

  const storage = profile();
  const launch = (afterUpdate = false) => controller(storage, {origin,publicKey,post,
    ...(linked && (afterUpdate ? {version:inputs.target} : {version:inputs.base,baseline:!inputs.forward}))});
  let expired, delayed, issued, account, first, saved, returning;
  try {
    await check('two isolated SMTP recipients and a fresh request from the Desktop controller', async () => {
      assert.equal(await sql("select count(*) from auth.users where email in ('" + primary + "','" + secondary + "')"), '0');
      mark('sign-in');
      expired = await send(secondary, '/register', '', 'expiry-control');
      issued = performance.now();
      delayed = await display(expired.jar, codes, expired.code);
      assert.ok(delayed.code === expired.code && !delayed.connect);
      mark('sign-in');
      first = launch();
      const preflight = await bind(first);
      const session = await send(primary, preflight.path, preflight.connection);
      mark('code-check');
      account = await id(primary);
      assert.notEqual(account, await id(secondary));
      assert.equal(await ledger(account), '0:0');
      assert.ok(expired.code !== session.code);
      const wrong = (session.code[0] === '0' ? '1' : '0') + session.code.slice(1);
      assert.ok(wrong !== expired.code);
      measures.wrongCode = await invalid(session, wrong);
      measures.wrongRecipient = await invalid(session, expired.code);
      const denied = await form(resend, session.jar, {csrf:session.csrf, ...responseField()});
      const wait = Number(denied.headers.get('retry-after'));
      assert.equal(denied.status,429);
      assert.ok(Number.isInteger(wait) && wait > 0 && wait <= 60);
      assert.equal(mailCount(), 2);
      measures.resendCooldown = denied.status;
      await delay((wait + 1) * 1000);
      const fields = await display(session.jar, resend);
      const beforeResend = mailCount();
      assert.equal(beforeResend, 2);
      mark('smtp');
      const resent = await form(resend, session.jar, {...fields, ...responseField()});
      redirected(resent, '/auth/website?notice=resent');
      const replacement = await deliver(beforeResend,primary,'replacement');
      mark('code-check');
      assert.ok(replacement !== session.code);
      measures.replacedCode = await invalid(session,session.code);
      const values = await display(session.jar, codes, replacement);
      assert.ok(values.connect && values.csrf === session.csrf && values.code === replacement);
      const accepted = await form(codes, session.jar, values);
      redirected(accepted,trial);
      const browser = cookie(accepted,'__Host-editorlm-session');
      const replay = await form(codes, session.jar, values);
      noSession(replay);
      assert.equal(replay.status,410);
      measures.replayedCode = replay.status;
      assert.equal(await ledger(account),'0:0');
      const jar = browser + '; ' + preflight.connection;
      mark('trial-consent');
      const consent = await display(jar, trial);
      assert.ok(consent.csrf && consent.connect && consent.selection === 'default' && consent.consent === 'yes');
      const rejected = await form(trial, jar, {...consent, consent:'no'});
      assert.equal(rejected.status,409);
      measures.refusedConsent = rejected.status;
      assert.equal(await ledger(account),'0:0');
      assert.deepEqual(first.calls, ['start']);
      const activated = await form(trial, jar, consent);
      measures.first = await accept(first, preflight, activated, account);
      mark('entitlement');
      measures.assignments = await active(account);
      if (linked) measures.firstGrantMs = Math.round(performance.now() - issued);
      await form(trial,jar,consent);
      measures.afterRepeat = await active(account);
      first.close();
    });
    await check('saved entitlement is rechecked without another login and returning sign-in has one grant', async () => {
      mark('saved-profile');
      saved = launch();
      await saved.verify(account);
      assert.deepEqual(saved.calls, ['entitlement']);
      assert.equal(saved.opened.length,0);
      measures.reopened = saved.calls;
      saved.close();
      if (linked) {
        mark('project-update');
        const {runClient} = require('../desktop/test/registration-client.cjs');
        Object.assign(measures, await service.run({storage,origin,publicKey,account}, runClient));
        assert.equal(await active(account), 1);
        assert.equal(mailCount(),3);
      }
      storage.clear();
      await delay(61000); // A fresh login must honor the actual per-address cooldown.
      returning = launch(true);
      const next = await bind(returning);
      const resumed = await send(primary,next.path,next.connection,'returning');
      mark('code-check');
      const fields = await display(resumed.jar,codes,resumed.code);
      const approved = await form(codes,resumed.jar,fields);
      measures.returning = await accept(returning,next,approved,account);
      mark('entitlement');
      measures.afterReturn = await active(account);
      measures.messages = mailCount();
      assert.equal(measures.messages,4);
      if (linked) {
        measures.smtp = receipts;
        measures.verifiedLeases = service.verifiedLeases();
        assert.equal(measures.verifiedLeases, 7); // Includes the return sign-in at the target version.
      }
      returning.close();
      storage.clear();
    });
    await check('a real 900-second expiry rejects the delayed code and issues no credit', async () => {
      mark('expired-code');
      await render({action:'waiting-for-expiry'});
      const waiting = performance.now();
      if (linked) measures.beforeExpiryMs = Math.round(waiting - issued);
      await delay(Math.max(0, issued + 902000 - waiting));
      const elapsed = performance.now();
      if (linked) measures.expiryWaitMs = Math.round(elapsed - waiting);
      measures.elapsedSeconds = Math.floor((elapsed - issued) / 1000);
      assert.ok(measures.elapsedSeconds >= 900);
      const response = await form(codes, expired.jar, delayed);
      noSession(response);
      assert.equal(response.status,410);
      measures.expiredCode = response.status;
      const never = await id(secondary);
      assert.equal(await ledger(never),'0:0');
      assert.equal(await sql("select count(*) from public.editorlm_plan_assignments where account_id='" + never + "'"),'0');
      assert.equal(await active(account),1);
    });
    console.log('editorlm-auth-qa-v1 ' + JSON.stringify(measures));
  } finally {
    first?.close(); saved?.close(); returning?.close();
    storage.clear();
    lines.close(); process.stdin.pause(); pipe.end();
  }
}
module.exports = {enroll};
