'use strict';
// No real application profile, provider, shell integration or account is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {runInNewContext} = require('node:vm');
const runtime = require('../access/languages.js');
const {locales, direction} = runtime;
const {openingLanguage, websiteDisplayUrl} = require('../access/entry-locale.cjs');
const account = require('../access/account-text.js');
const update = require('../access/update-text.js');
const diagnostic = require('../access/diagnostic-text.cjs');
const {preparationMessageKey} = require('../access/prepare-agents.cjs');
const {viewLocale} = require('../access/session-broker.cjs');
const access = path.resolve(__dirname,'../access');
const source = name => fs.readFileSync(path.join(access,name),'utf8');
function temporary(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'entry-language-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true,maxRetries:3}));
  return folder;
}

test('launcher catalogues cover every locale with the same values to interpolate',()=>{
  assert.deepEqual(locales,['en','fr','es','ar','he']);
  const slots = text => (text.match(/\{[A-Za-z]\w*\}/g)||[]).sort();
  for (const {messages} of [account,update,diagnostic]) {
    for (const [key,row] of Object.entries(messages)) {
      assert.deepEqual(Object.keys(row).sort(),[...locales].sort(),key);
      for (const locale of locales) {
        const text = row[locale];
        assert.equal(typeof text,'string',key);
        assert.ok(text.trim(),key);
        assert.deepEqual(slots(text),slots(row.en),key+'.'+locale);
        if (locale !== 'he') assert.doesNotMatch(text,/[\u0590-\u05ff]/u,key);
        assert.doesNotMatch(text,/[\u202a-\u202e]/u,key);
      }
    }
  }
});

test('a modular host can load the same dictionaries as the sandboxed browser',t=>{
  const root = temporary(t);
  fs.writeFileSync(path.join(root,'package.json'),'{"type":"module"}');
  const folder = path.join(root,'out','editorlm-access');
  fs.mkdirSync(folder,{recursive:true});
  for (const name of ['package.json','languages.js','account-text.js','update-text.js','entry-locale.cjs','diagnostic-text.cjs']) {
    fs.copyFileSync(path.join(access,name),path.join(folder,name));
  }
  assert.deepEqual(require(path.join(folder,'languages.js')).locales,locales);
  assert.equal(typeof require(path.join(folder,'entry-locale.cjs')).openingLanguage,'function');
  assert.deepEqual(require(path.join(folder,'diagnostic-text.cjs')).messages,diagnostic.messages);
  for (const [name,api] of [['account',account],['update',update]]) {
    const html = source(name+'.html');
    assert.match(html,/<body hidden>/);
    assert.match(html,/default-src 'none'; .*script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'/);
    assert.doesNotMatch(html,/[\u0590-\u05ff]|unsafe-inline|unsafe-eval|https?:\/\//u);
    assert.deepEqual([...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m=>m[1]),
      ['languages.js',name+'-text.js',name+'.js']);
    const module = require(path.join(folder,name+'-text.js'));
    assert.deepEqual(module.messages,api.messages);
    const browser = {};
    browser.window = browser;
    runInNewContext(source('languages.js'),browser);
    runInNewContext(source(name+'-text.js'),browser);
    const page = name==='account' ? browser.EditorLmAccountText : browser.EditorLmUpdateText;
    for (const locale of locales) {
      const key = name==='account' ? 'initial' : 'title';
      assert.equal(module.format(locale,key),page.format(locale,key));
      assert.equal(page.format(locale,key),api.messages[key][locale]);
    }
  }
  assert.match(source('account.html'),/<title>EditorLM · Desktop<\/title>/);
  assert.match(source('gate.cjs'),/title: 'EditorLM · Desktop'/);
});

test('profile choice has no account or project data and a partial write preserves the prior choice',t=>{
  const root = temporary(t);
  const file = path.join(root,'opening-language');
  const systemReads = [];
  const app = {getPath(key){assert.equal(key,'userData');return root;},
    getPreferredSystemLanguages(){systemReads.push('languages');return ['ar-EG','he-IL'];},
    getLocale(){systemReads.push('locale');return 'fr-CA';}};
  const session = openingLanguage(app,fs);
  assert.equal(session.current,'en');
  assert.equal(session.choice,undefined);
  assert.deepEqual(fs.readdirSync(root),[]);
  for (const invalid of ['he-IL','EN','fr\n','__proto__',null,0,['he']]) assert.equal(session.choose(invalid),false);
  assert.equal(session.current,'en');
  assert.deepEqual(fs.readdirSync(root),[]);
  for (const locale of locales) {
    assert.equal(session.choose(locale),true);
    assert.equal(fs.readFileSync(file,'utf8'),locale);
    const restarted = openingLanguage(app,fs);
    assert.equal(restarted.current,locale);
    assert.equal(restarted.choice,locale);
    assert.deepEqual(fs.readdirSync(root),['opening-language']);
  }
  const failing = openingLanguage(app,{...fs,writeFileSync(fd) {
    fs.writeFileSync(fd,'x');
    throw Error('synthetic interrupted write');
  }});
  assert.equal(failing.choose('es'),false);
  assert.equal(failing.current,'es');
  assert.equal(openingLanguage(app,fs).current,'he');
  assert.deepEqual(fs.readdirSync(root),['opening-language']);
  for (const malformed of ['','[]','FR','es-MX','ar\n']) {
    fs.writeFileSync(file,malformed);
    assert.equal(openingLanguage(app,fs).current,'en');
    assert.equal(fs.readFileSync(file,'utf8'),malformed);
  }
  fs.unlinkSync(file);
  const readOnly=openingLanguage(app,{...fs,openSync(){throw Error('read-only');}});
  assert.equal(readOnly.choose('ar'),false);
  assert.equal(readOnly.current,'ar');
  assert.equal(openingLanguage(app,fs).current,'en');
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.deepEqual(systemReads,[]);
});

test('only unfragmented account and connect links on the configured origin accept a display hint',()=>{
  const origin='https://account.invalid';
  const url=origin+'/auth/connect?state=a&code=Ab-_9';
  assert.equal(websiteDisplayUrl(url,origin,'es'),url+'#ui_lang=es');
  for (const value of [url+'#',url+'#ui_lang=fr',origin+'/account#existing',origin+'/admin',
    origin+'/auth/connect/complete#proof',origin+'/account/office','https://other.invalid/account',
    'https://other@account.invalid/account','editorlm://account/sign-in?state=a','/account','']) {
    assert.equal(websiteDisplayUrl(value,origin,'ar'),value);
  }
  for (const choice of [undefined,null,'FR','fr-CA','en#other','__proto__',['ar']]) {
    assert.equal(websiteDisplayUrl(url,origin,choice),url);
  }
});

test('the local session hint labels only local report and update windows',()=>{
  for(const locale of locales) {
    for (const action of ['/diagnostics','/show-update','/download-update']) {
      assert.equal(viewLocale(action,locale),locale);
      for (const invalid of ['en, es','he-IL','AR',' es',null,undefined,['fr']]) assert.equal(viewLocale(action,invalid),undefined);
    }
    for (const action of ['/session','/refresh','/sign-out','/issue-source_locked','/ready','/workspace-ready',
      '/workspace-consent','/agent-retry','/update','/update-offer','/diagnostics?lang=en']) {
      assert.equal(viewLocale(action,locale),undefined);
    }
  }
});

test('browser guidance describes the language choice without losing window verification',()=>{
  const english = /English|anglais|inglés|באנגלית|إنجليز/iu;
  const language = {en:/language/, fr:/langue/, es:/idioma/, ar:/اللغة/, he:/השפה/};
  for (const locale of locales) {
    for (const key of ['welcome','opening','verifyWindow','noPlan','reauthenticate']) {
      assert.doesNotMatch(account.messages[key][locale],english,key+'.'+locale);
    }
    assert.match(account.messages.opening[locale],language[locale]);
    assert.match(account.messages.englishNotice[locale],english);
    const prompt = account.format(locale,{key:'verifyWindow',window:'A1BC2345'});
    assert.ok(prompt.includes('\u2066A1BC2345\u2069'));
    assert.match(prompt,/EditorLM/);
  }
});

test('approved setup and diagnostic notices are separate from ordinary message fallback',()=>{
  const macro = source('../installer.iss').match(/^#define SetupDetails "([^"]+)"/m)[1].replaceAll('%n%n',' ');
  const js = source('account.js');
  const body = js.slice(js.indexOf('function showSetupNotice()'),js.indexOf('const agentOptions'));
  for(const locale of locales) {
    const notice = {}, label = {};
    const values = {locale,direction,selective:true,get:key=>key==='notice'?notice:label,
      t: key=>account.format(locale,key)};
    runInNewContext(body+'\nshowSetupNotice()',values);
    assert.equal(notice.lang,locale==='he'?'he':'en');
    assert.equal(notice.dir,direction(notice.lang));
    assert.equal(label.hidden,locale===notice.lang);
    if (label.hidden) assert.equal(label.textContent,'');
    else assert.equal(label.textContent,account.messages.englishNotice[locale]);
    if (locale==='he') assert.match(notice.textContent,/הכניסה מאשרת הכנת פרויקט עם הסוכנים שנבחרו/);
    else {
      assert.equal(notice.textContent,macro);
      const approved = diagnostic.approval('en');
      assert.equal(diagnostic.approval(locale).detail,approved.detail);
      assert.ok(diagnostic.approval(locale).message.endsWith(approved.message));
    }
  }
});

test('all setup states and common failures can be redrawn while a task is running',()=>{
  const gate = source('gate.cjs');
  const start = gate.indexOf('function preparationStep(');
  const steps = runInNewContext(gate.slice(start,gate.indexOf('const diagnostics =')) + '\n({preparationProgress,componentStep})');
  const tokens = [];
  const progress = steps.preparationProgress([],(_name,_state,detail)=>tokens.push(detail),token=>tokens.push(token));
  for(const phase of ['downloading','retrying','verifying','extracting','installing','connecting','ready']) {
    progress.report('Claude Code',phase,25,100);
  }
  progress.report('Codex','downloading');
  progress.report('Codex','downloading',12345);
  for(const phase of ['downloading','retrying','verifying','verified','applying','pending']) {
    tokens.push(steps.componentStep({phase,bytes:25,total:100,done:71}));
  }
  for (const reason of ['agent_manifest_invalid','agent_registry_invalid','bundled_copilot_missing','agent_file_busy',
    'agent_disk_full','agent_write_denied','agent_size','agent_checksum','agent_store','agent_download_network',
    'agent_download_timeout','agent_incomplete','agent_engine_timeout','agent_install_timeout','agent_install_exit',
    'agent_registration','unexpected private text']) tokens.push(preparationMessageKey({preparation:{reason}}));
  for (const locale of locales) {
    for (const token of tokens) {
      const rendered = account.format(locale,token);
      assert.ok(rendered.trim(),JSON.stringify(token));
      assert.doesNotMatch(rendered,/NaN|undefined|unexpected private text|\{\w+\}/);
      assert.equal((rendered.match(/[\u2066-\u2068]/g)||[]).length,(rendered.match(/\u2069/g)||[]).length);
    }
    assert.ok(account.format(locale,{key:'percent',percent:25}).includes(new Intl.NumberFormat(locale,{style:'percent'}).format(0.25)));
    assert.ok(account.format(locale,{key:'verifyWindow',window:'A1BC2345'}).includes('\u2066A1BC2345\u2069'));
    for (const phase of ['initial','openingBrowser','loginFailed','browser','signIn','checking','subscription',
      'unavailable','failed','starterConsent','preparing','prepareFailed','workspaceFailed','saving','saveFailed']) {
      assert.equal(account.format(locale,phase),account.messages[phase][locale]);
    }
  }
});
