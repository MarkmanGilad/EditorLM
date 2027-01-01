'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { options, proof, main, authNames, required, serviceMinimum } = require('./test-desktop-registration-qa.cjs');

const revision = 'a'.repeat(40);
function success() {
  const trial = () => ({ entries: 1, units: 200000000, allowance: 200000000, assignments: 1, months: 1 });
  const service = Object.keys(required).flatMap(module => {
    const file = path.resolve(__dirname, '../gateway/account-service', module + '.py');
    return [...fs.readFileSync(file, 'utf8').matchAll(/^    def (test_\w+)\(/gm)]
      .map(match => module + '.Fixture.' + match[1]);
  });
  return {
    revision, ready: true, stage: 'complete', reset: true, auth: [...authNames], service,
    observed: {
      newAccount: true, emailAccepted: 303, registrationEmails: 1, callback: 'editorlm://account/sign-in',
      stateMatched: true, wrongVerifier: 410, redeemed: 200, replayed: 410, signedLeaseValid: true,
      initial: trial(), repeatedConsent: trial(), returningUser: trial(), returnEmails: 1,
      download: { resumed: 8192, grants: 2, storageRequests: 2, verifiedTransfers: 2 },
    },
  };
}

test('offline and preflight never implicitly opt into dependency preparation', () => {
  assert.equal(options([], {}, 'win32').mode, 'offline');
  assert.deepEqual(options(['--check'], {}, 'win32').missing, ['EDITORLM_TEST_WSL_DISTRO', 'EDITORLM_TEST_WSL_TOOLS']);
  assert.deepEqual(options(['--prepare-and-run'], {}, 'win32').missing, ['EDITORLM_TEST_WSL_DISTRO']);
  assert.throws(() => options(['--check', '--prepare-and-run'], {}, 'linux'));
  assert.throws(() => options(['--prepare'], {}, 'linux'));
  for (const bad of ['/tmp/elm-auth-qa-fake1234/..', '/tmp/public', 'https://example.invalid/cache']) {
    assert.deepEqual(options([], { EDITORLM_TEST_WSL_TOOLS: bad }, 'linux').missing, ['EDITORLM_TEST_WSL_TOOLS']);
  }
});

test('missing prerequisites produce a sanitized preflight and never produce a contract', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'elm-registration-preflight-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  assert.equal(main([], { EDITORLM_TEST_REPORT: folder }), 2);
  assert.deepEqual(fs.readdirSync(folder), ['registration-preflight.json']);
  const pre = JSON.parse(fs.readFileSync(path.join(folder, 'registration-preflight.json'), 'utf8'));
  assert.equal(pre.ready, false);
  assert.ok(pre.missing.includes('EDITORLM_TEST_WSL_TOOLS'));
});

test('proof reduces exact observations to the versioned offline handoff only', () => {
  assert.deepEqual(proof(revision, success()), {
    schema: 'editorlm.qa.desktop.registration.v1', revision, result: 'passed', localOnly: true,
    registration: true, emailVerified: true, pkce: true, oneTimeRedeem: true, entitlement: true,
    callback: 'editorlm://account/sign-in',
  });
});

test('an unrelated or missing authentication case cannot produce a registration proof', () => {
  for (let i = 0; i < authNames.length; i++) {
    const data = success();
    data.auth[i] = 'unrelated case';
    assert.throws(() => proof(revision, data));
    data.auth.splice(i, 1);
    assert.throws(() => proof(revision, data));
  }
  for (const field of Object.keys(success().observed)) {
    const data = success();
    delete data.observed[field];
    assert.throws(() => proof(revision, data));
  }
});

test('every service suite and each named security or entitlement case is required', () => {
  for (const [module, names] of Object.entries(required)) {
    const data = success();
    assert.ok(data.service.filter(name => name.startsWith(module + '.')).length >= serviceMinimum[module]);
    data.service = data.service.filter(id => !id.startsWith(module + '.'));
    assert.throws(() => proof(revision, data));
    for (const name of names) {
      const fields = success();
      fields.service = fields.service.map(id => id.endsWith('.' + name) ? module + '.Fixture.test_unrelated' : id);
      assert.throws(() => proof(revision, fields));
    }
  }
});

test('stale source, unclean shutdown, duplicate benefit or weak verification must fail closed', () => {
  for (const alter of [
    data => { data.revision = 'b'.repeat(40); }, data => { data.reset = false; },
    data => { data.observed.wrongVerifier = 200; }, data => { data.observed.replayed = 200; },
    data => { data.observed.initial.months = 3; }, data => { data.observed.returningUser.assignments = 2; },
    data => { data.observed.repeatedConsent.units *= 2; }, data => { data.observed.download.resumed = 0; },
    data => { data.observed.callback += '?unexpected'; }, data => { data.observed.extra = 'must not leave the test'; },
    data => { data.service.push(data.service[0]); },
  ]) {
    const data = success();
    alter(data);
    assert.throws(() => proof(revision, data));
  }
});

test('autonomous registration requires measured SMTP, browser, expiry and account results', () => {
  const { verify } = require('./test-desktop-registration-journey.cjs');
  const login = () => ({
    callback: 'editorlm://account/sign-in', wrongWindowIgnored: true,
    requests: ['start', 'redeem', 'entitlement'], replay: 410,
  });
  const body = {
    ...success(),
    auth: [
      'two isolated SMTP recipients and a fresh request from the Desktop controller',
      'saved entitlement is rechecked without another login and returning sign-in has one grant',
      'a real 900-second expiry rejects the delayed code and issues no credit',
    ],
    observed: {
      wrongCode: 303, wrongRecipient: 303, resendCooldown: 429, replacedCode: 303,
      replayedCode: 410, refusedConsent: 409, first: login(), assignments: 1,
      afterRepeat: 1, reopened: ['entitlement'], returning: login(), afterReturn: 1,
      messages: 4, elapsedSeconds: 902, expiredCode: 410,
    },
  };
  const renderer = {
    email: 3, code: 6, resend: 1, consent: 1, emptyConsentBlocked: true,
    duplicateBlocked: true, browserNetworkResponses: 0, profileRemoved: true,
  };
  assert.equal(verify(body, revision, renderer).observed.assignments, 1);
  for (const alter of [
    data => { data.revision = 'f'.repeat(40); }, data => { data.reset = false; },
    data => { data.auth.pop(); }, data => { data.service = []; },
    data => { data.observed.reopened = ['start', 'entitlement']; },
    data => { data.observed.elapsedSeconds = 899; }, data => { data.observed.expiredCode = 303; },
    data => { data.observed.replacedCode = 200; }, data => { data.observed.replayedCode = 200; },
    data => { data.observed.wrongRecipient = 200; }, data => { data.observed.resendCooldown = 303; },
    data => { data.observed.afterReturn = 2; }, data => { data.observed.afterRepeat = 2; },
    data => { data.observed.first.wrongWindowIgnored = false; },
    data => { data.observed.returning.replay = 200; }, data => { data.observed.refusedConsent = 200; },
    data => { data.observed.messages = 3; }, data => { data.observed.extra = 'unexpected-field'; },
  ]) {
    const invalid = structuredClone(body);
    alter(invalid);
    assert.throws(() => verify(invalid, revision, renderer));
  }
  for (const patch of [
    { emptyConsentBlocked: false }, { duplicateBlocked: false }, { browserNetworkResponses: 1 },
    { profileRemoved: false }, { code: 0 }, { email: 1 }, { resend: 0 }, { consent: 2 },
  ]) {
    assert.throws(() => verify(body, revision, { ...renderer, ...patch }));
  }
});

test('standalone browser uses the pinned local package or the main checkout without setup', () => {
  const { browserPackage } = require('./test-desktop-registration-journey.cjs');
  const vendor = path.resolve('vendor/rtf-markdown-editor');
  const common = path.resolve('example-checkout/.git');
  const local = path.join(vendor, 'node_modules/puppeteer-core');
  const shared = path.join(path.dirname(common), 'vendor/rtf-markdown-editor/node_modules/puppeteer-core');
  const unused = () => assert.fail('unexpected lookup');
  assert.equal(browserPackage({}, vendor, file => file === local, unused), local);
  assert.equal(browserPackage({}, vendor, file => file === shared, () => common), shared);
  assert.equal(browserPackage({EDITORLM_TEST_PUPPETEER_CORE: shared}, vendor, unused, unused), shared);
  assert.throws(() => browserPackage({EDITORLM_TEST_PUPPETEER_CORE: '../wrong'}, vendor, unused, unused));
  assert.throws(() => browserPackage({}, vendor, () => false, () => common));
  assert.throws(() => browserPackage({}, vendor, () => false, () => '../elsewhere/.git'));
  assert.throws(() => browserPackage({}, vendor, () => false, () => path.resolve('bare.git')));
});
