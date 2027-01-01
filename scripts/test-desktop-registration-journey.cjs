'use strict';
// One-shot QA only. The isolated browser collects the real form fields with
// zero network responses. The existing loopback client submits them, so this
// does not claim to test TLS, browser cookie policy or Windows URI routing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { spawn, spawnSync } = require('node:child_process');
const qa = require('./test-desktop-registration-qa.cjs');
const { withTestBrowser } = require('./qa-browser.cjs');
const root = path.resolve(__dirname, '..');
const mail = '/auth/website/send', code = '/auth/website/code', resend = '/auth/website/resend', trial = '/register/trial';
const buttons = {[mail]:'email',[code]:'code',[resend]:'resend',[trial]:'consent'};
const checks = [
  'two isolated SMTP recipients and a fresh request from the Desktop controller',
  'saved entitlement is rechecked without another login and returning sign-in has one grant',
  'a real 900-second expiry rejects the delayed code and issues no credit',
];
const base = {schema:'editorlm.qa.desktop.registration.journey.v1', localOnly:true,
  browserTransport:'offline DOM to loopback HTTP client', browserNetworkResponses:0, nativeOsDispatch:false,
  externalMail:false, productionAccount:false, humanProvider:'existing local fixture',
  storage:'disposable in-memory Electron adapter', releaseProof:false};

function git(...args) {
  const result = spawnSync('git', args, {cwd:root, encoding:'utf8', windowsHide:true});
  assert.equal(result.status,0);
  return result.stdout;
}

function verify(body, revision, renderer, inputs) {
  assert.equal(body.revision, revision);
  assert.equal(body.stage, 'complete');
  assert.equal(body.reset,true);
  assert.equal(body.ready,true);
  assert.deepEqual(body.auth,checks);
  assert.ok(Array.isArray(body.service) && body.service.length >= 36);
  for (const [module,names] of Object.entries(qa.required)) {
    const ids = body.service.filter(id => id.startsWith(module + '.')).map(id => id.split('.').at(-1));
    assert.ok(new Set(ids).size >= qa.serviceMinimum[module] && names.every(name=>ids.includes(name)));
  }
  const result = {callback:'editorlm://account/sign-in', wrongWindowIgnored:true,
    requests:['start','redeem','entitlement'], replay:410};
  const elapsedSeconds = body.observed?.elapsedSeconds;
  assert.ok(Number.isInteger(elapsedSeconds) && elapsedSeconds >= 900 && elapsedSeconds < 1200);
  assert.deepEqual(body.observed, {
    wrongCode:303,wrongRecipient:303,resendCooldown:429,replacedCode:303,replayedCode:410,
    refusedConsent:409, first:result,assignments:1,afterRepeat:1,reopened:['entitlement'],returning:result,
    afterReturn:1,messages:4,elapsedSeconds,expiredCode:410,
    ...(inputs && require('./test-desktop-registration-linked.cjs').validate(body,inputs)),
  });
  assert.deepEqual(renderer, {email:3,code:6,resend:1,consent:1,emptyConsentBlocked:true,duplicateBlocked:true,
    browserNetworkResponses:0,profileRemoved:true});
  return {serviceTests:body.service.length, checks:body.auth, observed:body.observed, renderer,
    invalidCodeRedirect:'code_invalid', syntheticPlan:{months:1, credits:200}, reset:body.reset};
}

async function submit(browser, item, script, renderer) {
  const {action,html,value,scriptHash} = item;
  assert.ok(Object.hasOwn(buttons,action) && typeof html === 'string' && html.length < 150000);
  assert.equal(createHash('sha256').update(script).digest('hex'),scriptHash);
  const page = await browser.newPage();
  let pageError = false;
  try {
    await page.setOfflineMode(true);
    await page.setRequestInterception(true);
    page.on('request', r => r.abort('blockedbyclient').catch(()=>{}));
    page.on('response', () => renderer.browserNetworkResponses++);
    page.on('pageerror', () => { pageError = true; });
    page.on('popup', child => { pageError = true; void child.close(); });
    await page.setContent(html, {waitUntil:'domcontentloaded',timeout:10000});
    const asset = '/assets/email-code.js' + (action === trial ? '?desktop-trial=1' : '');
    assert.ok(html.includes('src="' + asset + '"'));
    await page.addScriptTag({content:script});
    const form = 'form[action="' + action + '"]';
    const button = form + ' button[type="submit"]';
    await page.evaluate(selector => {
      const [target, second] = document.querySelectorAll(selector);
      if (!target || second || target.method !== 'post' || document.documentElement.lang !== 'en')
        throw Error('Unexpected form');
      window.submissions = [];
      document.addEventListener('submit', event => {
        if (event.target === target && event.isTrusted && !event.defaultPrevented)
          window.submissions.push(Array.from(new FormData(target)));
        event.preventDefault();
      });
    }, form);
    if (action === mail) {
      assert.match(value,/^qa-[a-f0-9-]{36}@example\.invalid$/);
      await page.type(form+' input[name="email"]',value);
    } else if (action === code) {
      assert.ok(/^\d{4}-\d{4}$/.test(value));
      await page.type(form + ' #email-code',value.replace('-',''));
      assert.ok(await page.$eval('#email-code',(el,expected) => el.value === expected,value));
    } else if (action === trial) {
      const checkbox = form + ' input[name="consent"]';
      assert.ok(await page.$eval(checkbox, el => el.required && !el.checked));
      await page.click(button);
      renderer.emptyConsentBlocked = await page.evaluate(() => window.submissions.length === 0);
      assert.ok(renderer.emptyConsentBlocked);
      await page.click(checkbox);
    }
    assert.equal(await page.$eval(button, el => el.disabled),false);
    await page.click(button);
    if (action === trial) {
      await page.click(button);
      await page.$eval(form, el => el.requestSubmit());
      renderer.duplicateBlocked = await page.$eval(button, el => el.disabled &&
        el.form.getAttribute('aria-busy') === 'true' && window.submissions.length === 1);
      assert.ok(renderer.duplicateBlocked);
    }
    const submissions = await page.evaluate(() => window.submissions);
    assert.equal(submissions.length,1);
    const fields = Object.fromEntries(submissions[0]);
    assert.equal(Object.keys(fields).length,submissions[0].length);
    assert.ok(!pageError && !renderer.browserNetworkResponses && page.url() === 'about:blank');
    renderer[buttons[action]]++;
    return fields;
  } finally { await page.close(); }
}

// A linked Git worktree may reuse the existing verified vendor installation.
// Never search other projects or install a browser on the host.
function browserPackage(env, vendor, exists = fs.existsSync, common = () =>
  git('rev-parse', '--path-format=absolute', '--git-common-dir').trim()) {
  const explicit = env.EDITORLM_TEST_PUPPETEER_CORE;
  if (explicit) {
    assert.ok(path.isAbsolute(explicit));
    return explicit;
  }
  const local = path.join(vendor, 'node_modules/puppeteer-core');
  if (exists(local)) return local;
  const base = common();
  assert.ok(path.isAbsolute(base) && path.basename(base) === '.git');
  const shared = path.join(path.dirname(base), 'vendor/rtf-markdown-editor/node_modules/puppeteer-core');
  assert.ok(exists(shared));
  return shared;
}

function linkedOptions(args) {
  const mode=args[1];
  const linked=mode==='--with-client'||mode==='--with-forward';
  const forward=mode==='--with-forward';
  if (args.length>2) {
    assert.deepEqual(args,['--prepare-and-run','--with-client','--previous-base','2.7.65']);
    return {linked,forward,previousBase:args[3]};
  }
  assert.deepEqual(args,linked?['--prepare-and-run',mode]:['--prepare-and-run']);
  return {linked,forward};
}

async function run(report) {
  const options=linkedOptions(process.argv.slice(2));
  const linked=options.linked && require('./test-desktop-registration-linked.cjs');
  const config = qa.options(['--prepare-and-run'], {
    EDITORLM_TEST_WSL_DISTRO: process.env.EDITORLM_TEST_WSL_DISTRO || 'Ubuntu-22.04',
  });
  assert.deepEqual(config.missing,[]);
  const revision = git('rev-parse','HEAD').trim();
  const clean = () => git('rev-parse','HEAD').trim() === revision && !git('status','--porcelain','--untracked-files=all');
  assert.ok(clean());
  report.revision = revision;
  if (linked) {
    report.stage = 'receipts';
    report.runId = linked.runId(process.env.EDITORLM_TEST_REPORT);
    report.source = linked.source(git,revision,options.forward,options.previousBase);
    report.stage = 'source';
  }
  const source = qa.material(revision,false,true,report.source?.inputs);
  const script = git('show',revision+':gateway/account-service/email-code.js').replaceAll('\r\n','\n');
  const vendor = path.join(root,'vendor/rtf-markdown-editor');
  const pkg = browserPackage(process.env, vendor);
  const manifest = require(path.join(pkg,'package.json'));
  assert.equal(manifest.name,'puppeteer-core');
  assert.equal(manifest.version,require(path.join(vendor,'package-lock.json')).packages['node_modules/puppeteer-core'].version);
  const puppeteer = require(pkg);
  const {exe,cmd,env} = qa.command({...config,mode:'journey'});
  report.stage = 'prepare';
  const child = spawn(exe,cmd,{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  const done = new Promise(resolve => {
    child.once('error',()=>resolve(1));
    child.once('close',status=>resolve(status??1));
  });
  child.stdin.on('error', () => {});
  const renderer = {email:0,code:0,resend:0,consent:0,emptyConsentBlocked:false,duplicateBlocked:false,browserNetworkResponses:0,profileRemoved:false};
  const lines = createInterface({input:child.stdout,terminal:false})[Symbol.asyncIterator]();
  let final;
  async function receive() {
    const line = await lines.next();
    assert.ok(!line.done && line.value.length <= 200000);
    const payload = JSON.parse(line.value);
    if (!payload.browser) {
      final = payload;
      return;
    }
    return payload.browser;
  }
  try {
    child.stdin.write(source);
    let item = await receive();
    if (item) {
      report.stage = 'forms';
      let profile;
      await withTestBrowser({launch(options) {
        profile = options.userDataDir;
        assert.ok(profile && /^(chrome|chromium)(\.exe)?$/i.test(path.basename(options.executablePath)));
        return puppeteer.launch({...options,pipe:true,args:[...options.args,'--disable-sync','--disable-extensions',
          '--disable-component-update','--disable-domain-reliability','--host-resolver-rules=MAP * ~NOTFOUND','--no-service-autorun']});
      }}, async browser => {
        while (item && item.action !== 'waiting-for-expiry') {
          const fields = await submit(browser,item,script,renderer);
          child.stdin.write(JSON.stringify({ok:true,fields})+'\n');
          console.log('Verified local form',buttons[item.action]);
          item = await receive();
        }
      });
      renderer.profileRemoved = !!profile && !fs.existsSync(profile);
      if (item?.action === 'waiting-for-expiry') {
        assert.ok(renderer.profileRemoved);
        report.stage = 'expiry';
        console.log('Controller return, signed entitlement, reopen and repeat login complete. Waiting for the original 900-second expiry.');
        child.stdin.write('{"ok":true}\n');
        assert.ok(!await receive());
      }
    }
  } finally {
    child.stdin.end();
    const status = await done;
    if (final && /^[a-z]{2,20}$/.test(final.stage)) report.worker = final.stage;
    if (final?.location && /^(?:test-(?:accounts-auth|desktop-registration(?:-controller|-journey-flow|-client-flow)?)|registration-client)\.cjs:\d+:\d+$/.test(final.location))
      report.location = final.location;
    if (Number.isSafeInteger(final?.line)) report.workerLine = final.line;
    if (linked && ['email-form','smtp','sign-in','desktop-return','code-check','trial-consent','entitlement',
      'saved-profile','project-update','download-grant','expired-code'].includes(final?.testStep)) report.testStep=final.testStep;
    report.reset = final?.reset === true;
    report.workerSucceeded = status === 0;
  }
  assert.ok(report.workerSucceeded && clean());
  Object.assign(report, verify(final,revision,renderer,report.source?.inputs));
  if (linked) {
    report.stage = 'registration-verified';
    const folder = process.env.EDITORLM_TEST_REPORT;
    const registration = linked.evidence(folder, report);
    linked.record(folder,registration);
    report.stage = 'delivery';
    await linked.verifyTransfer(folder,registration);
    assert.ok(clean());
    report.delivery = 'passed-local';
    report.installation = 'separate-Hyper-V-test';
    report.visualRestore = 'separate-Hyper-V-test';
  }
  Object.assign(report,{stage:'complete',result:'passed'});
}

module.exports = { verify, browserPackage, linkedOptions };
if (require.main === module) {
  require('./test-report.cjs').superviseEntry('desktop-registration-journey');
  const report = {...base,stage:'setup',result:'failed'};
  run(report).catch(error => {
    report.line = Number(error.stack?.match(/test-desktop-registration-journey\.cjs:(\d+)/)?.[1]) || undefined;
    if (['--with-client','--with-forward'].includes(process.argv[3]) && !['delivery','registration-verified'].includes(report.stage)) {
      const linked = require('./test-desktop-registration-linked.cjs');
      const folder = process.env.EDITORLM_TEST_REPORT;
      linked.record(folder,linked.evidence(folder,report));
    }
    process.exitCode = 1;
  }).finally(() => {
    fs.writeFileSync(path.join(process.env.EDITORLM_TEST_REPORT,'registration-journey.json'),JSON.stringify(report,null,2)+'\n',
      {flag:'wx',mode:0o600});
    console.log('Standalone test',report.result,report.stage);
  });
}
