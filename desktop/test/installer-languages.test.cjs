'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync, existsSync, mkdirSync, copyFileSync, mkdtempSync, readdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const {locales} = require('../access/languages.js');
const read = name => readFileSync(join(__dirname,'..',name),'utf8');
const setup = read('installer.iss');

test('all five setup languages share one Ready page and the same required progress values', () => {
  const resources = [...setup.matchAll(/^Name: "([a-z]+)"; MessagesFile: "([^"]+)"/gm)];
  assert.equal(resources[0][1],'en');
  assert.deepEqual(resources.map(row=>row[1]),['en','fr','es','ar','he']);
  assert.deepEqual(resources.map(row=>row[1]),locales);
  assert.match(setup,/^ShowLanguageDialog=no$/m);
  assert.match(setup,/^LanguageDetectionMethod=none$/m);
  assert.doesNotMatch(setup,/CreateCustomPage|transcri|speech/i);
  const entries = locale => Object.fromEntries([...(locale==='he' ? read('installer-he.isl') : setup)
    .matchAll(new RegExp('^'+ (locale==='he' ? '' : locale+'\\.') + '(\\w+)=(.+)$','gm'))]
    .map(row=>[row[1],row[2]]));
  const en=entries('en');
  const approved = setup.match(/^#define SetupDetails "(.+)"$/m)[1];
  assert.match(approved,/Search indexing uses EditorLM credits/);
  assert.match(approved,/Microsoft Azure is optional\.$/);
  const choice = {en:/change the language/, fr:/changer de langue/, es:/cambiar el idioma/,
    ar:/تغيير اللغة/, he:/לשנות את השפה/};
  const details = {fr:/Les détails ci-dessous sont en anglais\.$/,
    es:/Los detalles figuran en inglés a continuación\.$/, ar:/تفاصيل الإعداد أدناه بالإنجليزية\.$/};
  for(const code of locales) {
    const labels=entries(code);
    for (const key of Object.keys(en)) assert.ok(labels[key], code + ' ' + key);
    assert.equal(labels.InstallProgress.match(/%1%%/g)?.length,1);
    const navigation = labels.FirstSetup.split('%n%n')[0];
    assert.match(navigation,choice[code]);
    if (details[code]) assert.match(navigation,details[code]);
    assert.doesNotMatch(navigation.replace(details[code] || /$/, ''),/English|anglais|inglés|באנגלית|إنجليز/iu);
    if(code!=='he') {
      assert.ok(labels.FirstSetup.endsWith('%n%n{#SetupDetails}'));
      assert.doesNotMatch(JSON.stringify(labels),/[\u0590-\u05ff]/);
    }
  }
  const distribution = read('macos-distribution.xml');
  assert.match(distribution,/<title>EditorLM Desktop<\/title>/);
  assert.doesNotMatch(distribution,/[\u0590-\u05ff]/);
});

const compiler = [process.env.EDITORLM_TEST_ISCC, ...[process.env.LOCALAPPDATA, process.env['ProgramFiles(x86)']]
  .filter(Boolean).map(root=>join(root,root===process.env.LOCALAPPDATA?'Programs':'','Inno Setup 6','ISCC.exe'))]
  .find(file=>file&&existsSync(file));

test('installed Inno compiler can parse all language resources without producing an installer',
  {skip:!compiler || !process.env.EDITORLM_TEST_REPORT}, () => {
    const temp = tmpdir();
    assert.doesNotMatch(temp,/dropbox/i);
    const root=mkdtempSync(join(temp,'language-iss-'));
    const payload=join(root,'payload'), icons=join(payload,'resources','app','resources','win32');
    mkdirSync(icons,{recursive:true});
    copyFileSync(join(__dirname,'../icons/editorlm.ico'),join(icons,'code.ico'));
    const result=spawnSync(compiler,['/O-','/DVersion='+require('../../package.json').version,
      '/DPayload='+payload,'/DOutput='+root,join(__dirname,'../installer.iss')],
      {windowsHide:true,encoding:'utf8',timeout:30000});
    assert.ifError(result.error);
    console.log(result.stdout);
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(readdirSync(root),['payload']);
  });
