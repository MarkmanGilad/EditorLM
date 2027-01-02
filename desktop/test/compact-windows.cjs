// The actual offline pages in a private, disposable headless browser. No
// account, installer or external page opens. Only preload callbacks are simulated.
'use strict';
if (require.main === module) require('../../scripts/test-report.cjs').superviseEntry('compact-windows');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {pathToFileURL} = require('node:url');
const {withTestBrowser} = require('../../scripts/qa-browser.cjs');
const {locales, nativeNames, direction} = require('../access/languages.js');
const {openingLanguage} = require('../access/entry-locale.cjs');
const {format} = require('../access/account-text.js');
const {messages:updates} = require('../access/update-text.js');
const output = path.join(process.env.EDITORLM_TEST_REPORT, 'compact');
const results = [];

async function checkControls(page, scenario, ids) {
  const {locale, width, height, name, zoom} = scenario;
  const issues = await page.evaluate(({names, locale, expectedDir, zoom}) => {
    const bad = [];
    const root = document.documentElement;
    if (root.lang !== locale || root.dir !== expectedDir) bad.push('wrong language or direction');
    if (root.scrollWidth > innerWidth) bad.push('horizontal overflow ' + (root.scrollWidth - innerWidth));
    // At 200% zoom, content may scroll vertically. It must stay keyboard accessible.
    if (!zoom && root.scrollHeight > innerHeight) bad.push('vertical overflow ' + (root.scrollHeight - innerHeight));
    if (locale !== 'he' && /[\u0590-\u05ff]/u.test(document.body.innerText.replaceAll('עברית',''))) bad.push('unexpected Hebrew');
    for (const id of names) {
      const el = document.getElementById(id);
      if (zoom) el.scrollIntoView({block:'center'});
      const rect = el.getBoundingClientRect();
      const center = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!rect.width || !rect.height || (!zoom && (rect.top < 0 || rect.bottom > innerHeight))
          || rect.left < -1 || rect.right > innerWidth + 1 || !el.contains(center) || el.disabled) bad.push(id);
    }
    return bad;
  }, {names:ids,locale,expectedDir:direction(locale),zoom});
  const key = [locale, width + 'x' + height, name].join('-');
  results.push({key,issues});
  if (issues.length || ((width === 626 || width === 490 || zoom) && ['initial','network','waiting','ready','subscription'].includes(name))) {
    await page.screenshot({path:path.join(output,key+'.png'),fullPage:true});
  }
}

async function checkAccount(page, scenario) {
  const {locale} = scenario;
  const show = async (token, phase, tasks, ids, name=phase, selective=true, temporary=false) => {
    await page.evaluate(({text,phase,rows,language,selective,temporary}) => {
      window.accountStatus(text,phase,rows,selective,language,temporary);
    }, {text:format(locale,token),phase,rows:tasks,language:locale,selective,temporary});
    await checkControls(page,{...scenario,name},['language','message','diagnostics',...ids]);
  };
  await show('welcome', 'initial', [], ['agent-options','login','account','notice']);
  const options = await page.$eval('#language',select=>Array.from(select.options,o=>[o.value,o.lang,o.dir,o.textContent]));
  assert.deepEqual(options.map(option=>option[0]),['en','fr','es','ar','he']);
  assert.deepEqual(options, locales.map(code=>[code,code,direction(code),nativeNames[code]]));
  const mode = await page.$eval('#notice',el=>[el.lang,el.dir,getComputedStyle(el).textAlign,getComputedStyle(el).display]);
  assert.deepEqual(mode, [locale === 'he' ? 'he' : 'en', locale === 'he' ? 'rtl' : 'ltr','start','block']);
  await show('welcome','initial',[],['agent-choice','first-agent','login','account','notice'],'manual',false);
  await show('welcome','initial',[],['agent-options','login','account','notice','language-warning'],'temporary',true,true);
  const codex = '#agent-options input[value="openai.chatgpt"]';
  await page.click(codex);
  assert.equal(await page.$eval('#login', el => el.disabled), true);
  await page.click(codex);
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt');
  await page.click('#agent-options input[value="anthropic.claude-code"]');
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt,anthropic.claude-code');
  await page.click('#agent-options input[value="github.copilot-chat"]');
  assert.equal(await page.evaluate(() => window.action), 'agents:openai.chatgpt,anthropic.claude-code,github.copilot-chat');
  await page.focus('#language');
  const next = direction(locale) === 'rtl' ? 'en' : 'he';
  await page.keyboard.press(next === 'he' ? 'End' : 'Home');
  assert.equal(await page.evaluate(() => window.action),'locale:'+next);
  const held = await page.evaluate(({next,text})=>{
    window.accountStatus(text,'initial',[],true,next);
    return [document.activeElement.id,document.documentElement.dir,document.querySelectorAll('#agent-options input:checked').length,window.action];
  }, {next,text:format(next,'welcome')});
  assert.deepEqual(held,['language',direction(next),3,'locale:'+next]);
  await show('opening','openingBrowser',[],[]);
  await show({key:'verifyWindow',window:'1A2B3C4D'},'browser',[],['login']);
  await show('afterCheck','checking',[],[]);
  await show('reauthenticate','signIn',[],['login','agent-options','notice','account']);
  await show('expired','loginFailed',[],['login']);
  await show('noPlan','subscription',[],['retry','account']);
  await show('offline','unavailable',[],['retry','login','account']);
  await show('actionFailed','failed',[],['retry','login','account']);
  await show('oneTime','starterConsent',[],['login','notice','account']);
  await show({key:'appInstall',count:12150,total:25000},'preparing',undefined,[],'component');
  assert.equal(await page.$eval('#tasks', el => el.hidden), true);
  assert.equal(await page.$eval('#retry', el => el.hidden), true);
  await show('incomplete','workspaceFailed',undefined,['retry']);
  await page.click('#retry');
  assert.equal(await page.evaluate(() => window.action), 'retry');
  const tasks = [format(locale,'documentsTask'), 'Codex', 'Claude Code', 'Copilot', format(locale,'editorTask')]
    .map((name, i) => ({name, state: i === 4 ? 'run' : 'done'}));
  await show('openingEditor','preparing',tasks,['tasks'],'opening');
  tasks[4].state = 'wait';
  tasks[4].detail = format(locale,'afterSetup');
  tasks[2].state = 'run';
  tasks[2].percent = 92;
  tasks[2].detail = format(locale,{key:'size',mb:110,size:120});
  await show({key:'downloadWithProgress',name:'Claude Code',percent:92,mb:110,size:120},'preparing',tasks,['tasks'],'transfer');
  tasks[2].state = 'failed';
  delete tasks[2].percent;
  delete tasks[2].detail;
  await show('network','prepareFailed',tasks,['retry'],'network');
  await show('copilotMissing','prepareFailed',tasks,['retry'],'assistant');
  for (const key of ['manifestInvalid','registryInvalid','fileBusy','diskFull','writeDenied','corruptFile',
    'noExtension','engineTimeout','installTimeout','installIncomplete','setupIncomplete']) {
    await show(key,'prepareFailed',tasks,['retry'],key);
  }
  await page.click('#retry');
  assert.equal(await page.evaluate(() => window.action), 'retry');
  await page.evaluate(()=>window.lockAccount());
  await show('chooseFile','saving',[],[]);
  await show('savePending','saveFailed',[],['save','retry']);
  assert.equal(await page.$eval('#login',el=>el.hidden),true);
  await page.click('#save');
  assert.equal(await page.evaluate(()=>window.action),'save');
}

async function checkUpdate(page, scenario) {
  const {locale} = scenario;
  const show = async (state,ids,name=state.phase) => {
    await page.evaluate(data=>window.updateStatus(data),{version:'9.9.9',locale,...state});
    await checkControls(page,{...scenario,name},['message','close',...ids]);
  };
  await show({phase:'waitingWindows',windows:true,unsigned:true,waitUntil:Date.now()+180000},
    ['warning','amount','progress'],'waiting');
  assert.equal(await page.$eval('#progress', el => el.hasAttribute('value')), false);
  await page.focus('#close');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.action), 'close');
  await show({phase:'windowsTimeout',finished:true,canReveal:true},['showFile']);
  await page.click('#showFile');
  assert.equal(await page.evaluate(()=>window.action),'showFile');
  await show({phase:'opening',windows:true,unsigned:true,waitUntil:Date.now()+180000},['warning','amount','progress']);
  await show({phase:'verifying',windows:false,unsigned:true},['progress'],'mac');
  assert.equal(await page.$eval('#warning',el=>el.hidden),true);
  assert.equal(await page.$eval('#message',el=>el.textContent),updates.finalMac[locale]);
  await show({phase:'checking'},['progress']);
  await show({phase:'saving',component:true},['progress']);
  await show({phase:'verifying',windows:true,unsigned:true},['progress','warning'],'win');
  await show({phase:'downloading',unsigned:true,bytes:5242880,total:20971520},['progress','amount','warning']);
  assert.equal(await page.$eval('#progress',el=>el.value),25);
  for (const phase of ['componentInvalid','failed','current','offerChanged','restartFailed','windowsStopped',
    'installerFailed','unavailable']) await show({phase,finished:true},[]);
  await show({phase:'saveIncomplete',component:true,finished:true,canRestart:true},['restart']);
  await show({phase:'componentReady',component:true,finished:true,canRestart:true},['restart'],'ready');
  await page.click('#restart');
  assert.equal(await page.evaluate(() => window.action), 'restart');
}

// Reload the actual page with a fresh preference reader against a private
// directory. A failed replacement must retain the previous explicit choice.
async function checkReopen(page, url) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'opening-language-'));
  const app = {getPath:()=>profile,getPreferredSystemLanguages:()=>['he-IL','ar-EG'],getLocale:()=> 'he'};
  const width = 626, height = 440;
  if (page.setViewportSize) await page.setViewportSize({width,height});
  else await page.setViewport({width,height});
  async function draw(locale,name,temporary=false) {
    await page.evaluate(({locale,text,temporary})=>window.accountStatus(text,'initial',[],true,locale,temporary),
      {locale,text:format(locale,'welcome'),temporary});
    const ids = ['language','login','agent-options','notice','account','diagnostics'];
    if (temporary) ids.push('language-warning');
    await checkControls(page,{locale,name,width,height},ids);
    assert.equal(await page.$eval('#language',el=>el.value),locale);
    assert.equal(await page.$eval('#language-warning',el=>!el.hidden),temporary);
    await page.screenshot({path:path.join(output,name+'.png'),fullPage:true});
  }
  async function reopen(expected,name,io=fs) {
    const session=openingLanguage(app,io);
    assert.equal(session.current,expected);
    await page.goto(url);
    assert.equal(await page.evaluate(()=>document.body.hidden),true);
    await draw(session.current,name);
    return session;
  }
  async function choose(session,locale,saved) {
    if (page.selectOption) await page.selectOption('#language',locale);
    else await page.select('#language',locale);
    const action=await page.evaluate(()=>window.action);
    assert.equal(action,'locale:'+locale);
    assert.equal(session.choose(action.slice(7)),saved);
    assert.equal(session.current,locale);
  }
  const first=await reopen('en','fresh-english');
  assert.deepEqual(fs.readdirSync(profile),[]);
  await choose(first,'ar',true);
  const second=await reopen('ar','reopen-explicit-arabic',{...fs,renameSync(){throw Error('fixture denied');}});
  await choose(second,'fr',false);
  await draw(second.current,'temporary-french',true);
  await reopen('ar','reopen-after-write-failure');
  assert.deepEqual(fs.readdirSync(profile),['opening-language']);
}

async function main() {
  const dependency = path.resolve(__dirname,'../../vendor/rtf-markdown-editor/node_modules/puppeteer-core');
  const launcher = fs.existsSync(dependency) ? require(dependency) : require('playwright').chromium;
  fs.mkdirSync(output,{recursive:true});
  await withTestBrowser(launcher, async browser => {
    const access = fs.mkdtempSync(path.join(os.tmpdir(),'account-screen-'));
    fs.cpSync(path.resolve(__dirname,'../access'), access, {recursive:true});
    fs.copyFileSync(path.resolve(__dirname,'../../media/editorlm.png'), path.join(access,'account-mark.png'));
    const base = pathToFileURL(access).href + '/';
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const fixture = () => {
      const act = value => { window.action = value; };
      window.editorlmAccount = {act, status: cb => { window.accountStatus = cb; }, locking: cb => { window.lockAccount = cb; }};
      window.editorlmUpdate = {status: cb => { window.updateStatus = cb; },
        close: () => act('close'), restart: () => act('restart'), showFile: () => act('showFile')};
    };
    if (page.route) {
      await page.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
      await page.addInitScript(fixture);
    } else {
      await page.setRequestInterception(true);
      page.on('request', request => request.url().startsWith(base) ? request.continue() : request.abort());
      await page.evaluateOnNewDocument(fixture);
    }
    console.log('Local Chromium', await browser.version(), process.platform, process.arch, 'isolated preload fixture');
    try {
      await checkReopen(page,base+'account.html');
      for (const [name, sizes, check] of [
        ['account', [[626,440],[606,421],[606,365],[440,365],[424,326],[313,220,true]], checkAccount],
        ['update', [[490,330],[456,281],[400,290],[384,251],[245,165,true]], checkUpdate]
      ]) {
        for (const [width,height,zoom=false] of sizes) {
          if (page.setViewportSize) await page.setViewportSize({width,height});
          else await page.setViewport({width,height});
          for (const locale of locales) {
            await page.goto(base+name+'.html');
            await page.evaluate(()=>document.fonts.ready.then(()=>true));
            assert.equal(await page.evaluate(()=>document.body.hidden),true);
            await check(page,{locale,width,height,zoom});
          }
        }
      }
    } finally {
      fs.writeFileSync(path.join(output,'layouts.json'),JSON.stringify({results,errors},null,2)+'\n');
    }
    assert.deepEqual(errors, []);
    const failures = results.filter(item=>item.issues.length);
    console.log(results.length,'layouts,',failures.length,'failures');
    assert.deepEqual(failures, []);
  });
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
