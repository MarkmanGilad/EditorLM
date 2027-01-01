'use strict';

// Optional diagnostic only. Browser requests stay inside the test interceptor.
// The two real local HTTP posts use the existing synthetic registration fixture.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const assert = require('node:assert/strict');
const qa = require('./test-desktop-registration-qa.cjs');
const {withTestBrowser} = require('./qa-browser.cjs');
require('./test-report.cjs').superviseEntry('desktop-registration-form');

const root = path.resolve(__dirname, '..');
const counter = {blockedRequests: 0, responses: 0, popups: 0};
const result = {stage: 'fixture', status: 'failed', browserPostSent: false, realHumanVerification: false,
  nativeDispatch: false, liveOfferVerified: false, counter, cases: []};

function git(...args) {
  const child = spawnSync('git', args, {cwd:root, encoding:'utf8', windowsHide:true});
  assert.equal(child.status, 0);
  return child.stdout;
}

// Runs inside a disposable copy of the registration test. Never persist response
// bodies, redirect URLs, session data, query strings, codes or provider output.
async function consentPair(form, session, consent, page, browser, measured) {
  const pair = await Promise.all([0,1].map(async () => {
    const start = performance.now();
    const response = await form('/register/trial', session, consent);
    const finish = performance.now();
    const target = response.headers.get('location') || '';
    const route = target.startsWith('/auth/connect/complete?client=editorlm#') ? 'desktop' :
      target === '/register/trial' ? 'trial' : 'other';
    return {response, start, finish, route};
  }));
  measured.parallel = {
    overlapMs: Math.round(Math.min(...pair.map(r=>r.finish)) - Math.max(...pair.map(r=>r.start))),
    replies: pair.map(({response, route})=>({status:response.status, route})),
  };
  if (pair.some(r=>r.route === 'trial')) {
    const next = await page('/register/trial', browser);
    measured.parallel.followUpStatus = next.status;
    measured.parallel.redirectToAccount = next.headers.get('location') === '/account';
  }
  return pair.find(r=>r.route === 'desktop')?.response;
}

function service(revision) {
  const options = qa.options(['--diagnose'], process.env);
  assert.deepEqual(options.missing, []);
  const {exe, cmd, env} = qa.command(options);
  // Replace exactly one test call in memory. Fail closed if the fixture changes.
  const fixture = git('show', revision+':scripts/test-desktop-registration.cjs');
  const call = "const activated = await form('/register/trial', session, consent);";
  assert.equal(fixture.split(call).length, 2);
  const renderer = fs.readFileSync(path.join(__dirname,'test-desktop-registration-form.py'),'utf8');
  const instrumented = fixture.replace(call, ()=>[
    'const activated = await ('+consentPair.toString()+')(form, session, consent, page, browser, measured);',
    "const child = require('node:child_process').spawnSync(process.env.EDITORLM_TEST_PYTHON,",
    "['-B','-c',"+JSON.stringify(renderer)+"], {cwd:path.resolve('gateway/account-service'),timeout:30000});",
    "assert.equal(child.status,0); measured.forms=JSON.parse(child.stdout);"
  ].join('\n'));
  const header = JSON.stringify({revision,fixture:Buffer.from(instrumented).toString('base64')})+'\n';
  assert.ok(Buffer.byteLength(header)<64000);
  const bundle = qa.material(revision, false);
  const input = Buffer.concat([Buffer.from(header), bundle.subarray(bundle.indexOf(10)+1)]);
  const child = spawnSync(exe,cmd,{cwd:root, input, env, windowsHide:true, maxBuffer:2048*1024});
  const body = JSON.parse(child.stdout);
  if (Number.isInteger(body.line)) result.workerLine = body.line;
  assert.equal(child.status,0);
  const {parallel, forms, ...observed} = body.observed;
  qa.proof(revision, {...body, observed});
  assert.ok(Number.isInteger(parallel.overlapMs) && parallel.overlapMs>0);
  assert.equal(parallel.replies.length,2);
  for (const r of parallel.replies) {
    assert.ok(['desktop','trial','other'].includes(r.route) && Number.isInteger(r.status));
  }
  result.server = {overlapMs:parallel.overlapMs,
    replies:parallel.replies.map(({status,route})=>({status,route})),
    followUpStatus:Number.isInteger(parallel.followUpStatus)?parallel.followUpStatus:undefined,
    redirectToAccount:parallel.redirectToAccount === true, trial:observed.initial,
    repeated:observed.repeatedConsent, returning:observed.returningUser, reset:body.reset};
  assert.equal(forms.script,git('show',revision+':gateway/account-service/email-code.js').replaceAll('\r\n','\n'));
  return forms;
}

async function openPage(browser, forms, lang, scenario, run) {
  const type=scenario.split('-')[0];
  const sample = {lang, scenario, type};
  result.cases.push(sample);
  const page = await browser.newPage();
  try {
    await page.setOfflineMode(true);
    await page.setRequestInterception(true);
    page.on('request', request=>{counter.blockedRequests++;request.abort('blockedbyclient').catch(()=>{});});
    page.on('response',()=>counter.responses++);
    page.on('popup', popup=>{counter.popups++;popup.close().catch(()=>{});});
    page.on('pageerror',()=>{sample.pageError=true;});
    await page.setViewport({width:980,height:810});
    await page.setContent(forms[lang][type],{waitUntil:'domcontentloaded',timeout:8000});
    await page.addStyleTag({content:forms.style});
    // The current Desktop site is English-only. Exercise the same form in
    // RTL separately, without claiming that the live service localizes it.
    sample.simulatedRTL = scenario==='trial-rtl';
    if(sample.simulatedRTL) await page.evaluate(()=>{
      const root=document.documentElement;
      root.lang='he'; root.dir='rtl';
      document.querySelector('button[type="submit"]').textContent='הפעלת תקופת הניסיון';
    });
    assert.equal(forms[lang][type].split('/assets/email-code.js').length,2);
    await page.addScriptTag({content:forms.script});
    const meta = await page.evaluate(type=>{
      const root=document.documentElement;
      const el=document.querySelector(type==='mail' ? 'input[name="email"]' : type==='code' ? '#email-code' : 'input[name="consent"]');
      const form=el?.form;
      if(!form) return {};
      const button=form.querySelector('button[type="submit"]');
      el.dataset.check='field'; button.dataset.check='submit';
      const observations=window.qa={accepted:0,cancelled:0,invalid:0,realSubmitEvents:0,pointerAttempts:0,clickEvents:0};
      let clickTime=0;
      button.addEventListener('pointerdown', e=>{if(e.isTrusted)observations.pointerAttempts++;});
      button.addEventListener('click',e=>{
        if(e.isTrusted){
          observations.clickEvents++;
          const current=performance.now();
          if(clickTime)observations.intervalMs=Math.round(current-clickTime);
          clickTime=current;
        }
      });
      document.addEventListener('submit', e=>{
        if(e.target===form) {
          if(e.isTrusted)observations.realSubmitEvents++;
          observations[e.defaultPrevented?'cancelled':'accepted']++;
          if(type==='trial'&&!e.defaultPrevented){
            const data=new FormData(form);
            observations.payloadOK=observations.payloadOK!==false && data.get('consent')==='yes' &&
              ['csrf','review_id','selection','connect'].every(key=>data.getAll(key).length===1&&!!data.get(key));
          }
        }
        e.preventDefault();
      });
      form.addEventListener('invalid',()=>observations.invalid++,true);
      return {lang:root.lang,dir:root.dir,buttonHebrew:/[\u0590-\u05ff]/.test(button.textContent),
        visible:button.getBoundingClientRect().width>0, enabled:!button.disabled,
        required:el.required,actionOK:form.method.toLowerCase()==='post',fieldDir:el.dir};
    },type);
    const field='[data-check="field"]',btn='[data-check="submit"]';
    sample.actualLanguage=meta.lang;
    sample.direction=meta.dir;
    sample.langOK=meta.lang===(sample.simulatedRTL?'he':'en');
    sample.directionOK=meta.dir===(sample.simulatedRTL?'rtl':'ltr');
    sample.buttonLanguageOK=meta.buttonHebrew===sample.simulatedRTL;
    sample.initialButtonEnabled=meta.enabled;
    sample.buttonVisible=meta.visible;sample.postForm=meta.actionOK;sample.required=meta.required;
    if(type==='code')sample.leftToRightCode=meta.fieldDir==='ltr';
    assert.ok(meta.visible);
    await run(page,field,btn,sample);
    Object.assign(sample,await page.evaluate(()=>{
      const field=document.querySelector('[data-check="field"]');
      return {...window.qa,buttonDisabled:document.querySelector('[data-check="submit"]').disabled,
        busy:field.form.getAttribute('aria-busy')==='true',noNavigation:location.href==='about:blank'};
    }));
  } finally { await page.close(); }
}
// Intercept every request before the network. Exercise Chromium's own form
// navigation and Back after a failed activation, with the site's actual CSP.
async function retryAfterBack(browser,forms) {
  const page=await browser.newPage();
  const origin='https://trial.invalid';
  const metrics=result.interceptedNavigation={posts:0,scripts:0,unexpected:0};
  try {
    await page.setOfflineMode(true);
    await page.setRequestInterception(true);
    page.on('pageerror',()=>metrics.pageError=true);
    page.on('request',request=>{
      const url=new URL(request.url());
      const method=request.method();
      const headers={'Content-Security-Policy':forms.policy,'Cache-Control':'no-store'};
      const respond=(contentType,body,status=200)=>request.respond({headers,status,contentType,body})
        .catch(()=>metrics.responseError=true);
      if(url.origin===origin){
        if(url.pathname==='/register/trial'){
          if(method==='GET') return respond('text/html; charset=utf-8',forms.en.trial);
          if(method==='POST'){
            const data=new URLSearchParams(request.postData());
            if(data.get('consent')!=='yes'||!['csrf','review_id','selection','connect'].every(k=>data.get(k)))
              metrics.invalidData=true;
            metrics.posts++;
            return respond('text/html',metrics.posts===1?'<p>Try again</p>':'<p>Accepted</p>',
              metrics.posts===1?409:200);
          }
        }
        if(method==='GET'&&url.pathname+url.search===forms.trialScript){
          metrics.scripts++;
          return respond('application/javascript; charset=utf-8',forms.script);
        }
        if(method==='GET'&&url.pathname==='/assets/account.css') return respond('text/css',forms.style);
        if(method==='GET'&&url.pathname==='/favicon.ico') return respond('image/x-icon','',204);
      }
      metrics.unexpected++;
      request.abort('blockedbyclient').catch(()=>{});
    });
    const opts={waitUntil:'load',timeout:10000};
    const consent='form[action="/register/trial"] input[name="consent"]';
    const button='form[action="/register/trial"] button[type="submit"]';
    await page.goto(origin+'/register/trial',opts);
    for(const status of [409,200]){
      if(status===200) await page.goBack(opts);
      await page.waitForSelector(button,{visible:true,timeout:5000});
      assert.ok(await page.$eval(button,el=>!el.disabled&&!el.form.hasAttribute('aria-busy')));
      if(!await page.$eval(consent,el=>el.checked)) await page.click(consent);
      const [reply]=await Promise.all([page.waitForNavigation(opts), page.click(button)]);
      assert.equal(reply.status(),status);
      if(status===409) metrics.firstRejected=true;
      else metrics.retryAccepted=true;
    }
    assert.ok(metrics.scripts>=1&&metrics.posts===2&&!metrics.invalidData&&
      !metrics.unexpected&&!metrics.pageError&&!metrics.responseError);
  } finally { await page.close(); }
}
async function suite(browser,forms) {
  result.browserVersion=await browser.version();
  result.doubleClickMethod='Two trusted clicks, submission intercepted after form listeners';
  for(const language of ['he','en']) {
    await openPage(browser,forms,language,'mail-click',async(page,field,btn,row)=>{
      await page.click(btn);
      row.emptyBlocked=await page.evaluate(()=>window.qa.accepted===0);
      await page.type(field,'browser-form@example.invalid');
      await page.click(btn);
      await page.click(btn);
    });
    for(const mode of ['typed','paste-format','paste-digits']){
      await openPage(browser,forms,language,'code-'+mode,async(page,field,btn,row)=>{
        const token = '90451728';
        const shown = token.slice(0,4)+'-'+token.slice(4);
        await page.focus(field);
        if(mode==='typed') {
          await page.type(field,token.slice(0,3));
          await page.keyboard.press('Enter');
          row.incompleteBlocked=await page.evaluate(()=>window.qa.accepted===0);
          await page.type(field,token.slice(3));
        }else{
          const value=mode==='paste-format'?shown:token;
          row.pasteHandled=await page.$eval(field,(el,value)=>{
            const data=new DataTransfer();data.setData('text',value);
            return !el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
          },value);
        }
        row.formatOK=await page.$eval(field,(el,value)=>el.value===value&&el.checkValidity(),shown);
        if(mode==='typed') {
          await page.keyboard.press('Enter');
          await page.keyboard.press('Enter');
        } else {
          await page.click(btn);
          await page.click(btn);
        }
      });
    }
    for(const scenario of ['trial-click','trial-double','trial-enter','trial-repeat','trial-back','trial-error','trial-rtl']){
      await openPage(browser,forms,language,scenario,async(page,field,btn,row)=>{
        row.unchecked=await page.$eval(field,el=>!el.checked);
        await page.click(btn);
        row.requiredConsent=await page.$eval(btn,el=>window.qa.accepted===0&&window.qa.invalid>0&&
          !el.disabled&&!el.form.hasAttribute('aria-busy'));
        await page.click(field);
        row.checked=await page.$eval(field,el=>el.checked);
        const original = await page.$eval(btn,el=>el.textContent);
        if(scenario==='trial-error'){
          // An earlier form validator can reject the request. A deliberate
          // correction must still be able to submit without a reload.
          await page.$eval(btn,el=>el.form.addEventListener('submit',e=>e.preventDefault(),{capture:true,once:true}));
          await page.click(btn);
          row.recovered=await page.$eval(btn,el=>window.qa.accepted===0&&window.qa.cancelled===1&&
            !el.disabled&&!el.form.hasAttribute('aria-busy'));
        }
        if(scenario==='trial-enter'){
          await page.focus(btn);
          await page.keyboard.press('Enter');
          await page.keyboard.press('Enter');
        }else{
          await page.click(btn);
          if(scenario==='trial-double'||scenario==='trial-rtl') await page.click(btn);
          if(scenario==='trial-repeat') await page.$eval(btn,el=>el.form.requestSubmit());
        }
        row.initialAccepted=await page.evaluate(()=>window.qa.accepted);
        row.statusOK=await page.$eval(btn,(el,rtl)=>el.disabled&&el.form.getAttribute('aria-busy')==='true'&&
          el.textContent===(rtl?'מפעילים את תקופת הניסיון…':'Activating trial…'),row.simulatedRTL);
        if(scenario==='trial-back'){
          row.restored=await page.$eval(btn,(el,label)=>{
            window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
            return !el.disabled && !el.form.hasAttribute('aria-busy') && el.textContent===label &&
              el.form.elements.consent.checked && window.qa.accepted===1;
          },original);
          await page.click(btn);
          await page.click(btn);
        }
      });
    }
  }
  await retryAfterBack(browser,forms);
  for(const row of result.cases){
    row.ok=Boolean(row.langOK&&row.directionOK&&row.buttonLanguageOK&&row.initialButtonEnabled&&
      row.buttonVisible&&row.required&&row.postForm&&row.noNavigation&&!row.pageError&&
      row.accepted===(row.scenario==='trial-back'?2:1));
    if(row.type==='mail')row.ok=Boolean(row.ok&&row.emptyBlocked&&row.buttonDisabled&&row.busy);
    if(row.type==='code')row.ok=Boolean(row.ok&&row.leftToRightCode&&row.formatOK&&row.buttonDisabled&&row.busy&&
      (row.scenario==='code-typed'?row.incompleteBlocked:row.pasteHandled));
    if(row.type==='trial')row.ok=Boolean(row.ok&&row.requiredConsent&&row.unchecked&&row.checked&&
      row.initialAccepted===1&&row.payloadOK&&row.statusOK&&row.buttonDisabled&&row.busy&&
      (row.scenario!=='trial-back'||row.restored)&&(row.scenario!=='trial-error'||row.recovered)&&
      (row.scenario!=='trial-repeat'||row.cancelled===1));
  }
}

async function run() {
  assert.equal(process.argv.length, 2);
  result.revision = git('rev-parse','HEAD').trim();
  const vendor = path.join(root,'vendor/rtf-markdown-editor');
  const pkg = process.env.EDITORLM_TEST_PUPPETEER_CORE || path.join(vendor,'node_modules/puppeteer-core');
  assert.ok(path.isAbsolute(pkg));
  const manifest = require(path.join(pkg,'package.json'));
  assert.equal(manifest.name,'puppeteer-core');
  assert.equal(manifest.version,require(path.join(vendor,'package-lock.json')).packages['node_modules/puppeteer-core'].version);
  const puppeteer = require(pkg);
  result.stage = 'service';
  const forms = service(result.revision);
  result.stage = 'browser';
  const temp = fs.realpathSync(os.tmpdir());
  assert.match(path.basename(temp),/^elm-[a-zA-Z0-9]{6}$/);
  const profile = fs.mkdtempSync(path.join(temp,'form-profile-'));
  try {
    await withTestBrowser({launch(options) {
      assert.equal(path.basename(options.executablePath).toLowerCase(),'chrome.exe');
      return puppeteer.launch({...options,userDataDir:profile,pipe:true,
        args:[...options.args,'--disable-sync','--disable-extensions','--disable-component-update',
          '--disable-domain-reliability','--host-resolver-rules=MAP * ~NOTFOUND','--no-service-autorun']});
    }}, browser=>suite(browser,forms));
  } finally {
    assert.equal(fs.realpathSync(profile),profile);
    assert.equal(path.dirname(profile),temp);
    fs.rmSync(profile,{recursive:true,maxRetries:8,retryDelay:150});
    result.profileRemoved=!fs.existsSync(profile);
  }
  result.stage='assessment';
  assert.equal(result.cases.length,22);
  assert.equal(result.cases.filter(x=>x.ok).length,result.cases.length);
  assert.equal(counter.responses+counter.popups,0);
  result.status='passed';
}
run().catch(e=>{
  result.line=Number(e.stack?.match(/test-desktop-registration-form\.cjs:(\d+)/)?.[1])||0;
  process.exitCode=1;
}).finally(()=>{
  fs.writeFileSync(path.join(process.env.EDITORLM_TEST_REPORT,'registration-form-dom.json'),
    JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log('Optional registration diagnostic',result.status,result.stage,
    result.cases.filter(x=>x.ok).length+'/'+result.cases.length);
});
