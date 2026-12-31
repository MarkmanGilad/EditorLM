'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {managed} = require('../access/updates.cjs');

// Use the exact function embedded in VSCodium by build_gate.py.
const catalog = runInNewContext(readFileSync(join(__dirname, '..', 'builtin-catalog.js'), 'utf8') + '\neditorlmBuiltinCatalog');
const root = '/c:/Users/מורה א/AppData/Roaming/EditorLM/User/globalStorage/editorlm.editorlm/desktop-components/2.7.56/';
const overlay = {scheme:'file', path:root + 'ab'.repeat(32)};
const original = {scheme:'file', path:'/c:/Program Files/EditorLM/resources/app/extensions'};
const entry = (name, from = original, link = false) =>
  ({name, isDirectory:true, isSymbolicLink:link, resource:{scheme:'file', path:from.path + '/' + name}});
const stock = ['editorlm', 'editorlm.office-open-xml-viewer', 'editorlm.rtf-markdown-editor',
  'editorlm.email-reader', 'copilot', 'git', 'markdown-basics'].map(name => entry(name));

async function scan(changes, base = stock) {
  const calls = [];
  const result = await catalog({type:0, location:overlay}, async uri => {
    calls.push(uri);
    if (uri === overlay) return {children:changes, resource:uri, mtime:421};
    assert.equal(uri, original);
    return {children:base, resource:uri, mtime:527};
  }, () => original);
  assert.deepEqual(calls,[overlay, original]);
  assert.equal(result.resource, overlay);
  assert.equal(result.mtime, 421);
  return Array.from(result.children);
}

test('an update exposing only its new core preserves the dependency and the rest of the installed catalog', async () => {
  const core = entry('editorlm.editorlm',overlay);
  const result = await scan([core]);
  assert.deepEqual(result, [...stock.slice(1), core]);
  assert(result.includes(stock[1]));
  assert.deepEqual(await scan([]), stock);
  assert.deepEqual(await scan([entry('copilot',overlay,true),core]),result);
});

test('each replacement in the updater allowlist wins once and only once, including a new viewer', async () => {
  const replacements = Array.from(managed, name => entry(name,overlay));
  const kept = stock.filter(item => !managed.has(item.name) && item.name !== 'editorlm');
  assert.deepEqual(await scan(replacements), [...kept, ...replacements]);
  assert.deepEqual(await scan(replacements,stock.filter(item => item.name !== 'editorlm.email-reader')), [...kept, ...replacements]);
  const onlyOffice = entry('editorlm.office-open-xml-viewer',overlay);
  assert.deepEqual(await scan([onlyOffice]), [...stock.filter(item => item.name !== onlyOffice.name), onlyOffice]);
});

test('unknown entries, files and directory links cannot supersede a packaged extension', async () => {
  const entries = [entry('editorlm.editorlm',overlay,true), entry('editorlm.office-open-xml-viewer',overlay,true),
    entry('copilot',overlay), entry('extra',overlay), entry('editorlm',overlay),
    {...entry('editorlm.rtf-markdown-editor',overlay),isDirectory:false}];
  assert.deepEqual(await scan(entries), stock);
  await assert.rejects(scan([],[]),/packaged system extensions/);
});

test('normal, remote, development and user catalogs take the native single-resolution path', async () => {
  const snapshot = {children:stock};
  for (const [type,location] of [[0,original],[1,overlay],[2,overlay],[0,{...overlay,scheme:'vscode-remote'}],
    [0,{...overlay,path:overlay.path.slice(0,-1)}],[0,{...overlay,path:overlay.path+'/other'}],
    [0,{...overlay,path:overlay.path.replace('globalStorage','other')}],
    [0,{...overlay,path:overlay.path.replace('2.7.56','test')}]]){
    let calls = 0;
    assert.equal(await catalog({type,location}, async uri => {
      assert.equal(uri,location); calls++; return snapshot;
    }, () => assert.fail('Unexpected fallback')),snapshot);
    assert.equal(calls,1);
  }
});

test('the native workbench receipt rejects a partial second scan even if the core version matches', async t => {
  const fs = require('node:fs');
  const {verifySystemCatalog} = require('./component-workbench.cjs');
  const temp = fs.mkdtempSync(join(require('node:os').tmpdir(),'editorlm-scan-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const builtin = join(temp,'builtin');
  const caches = join(temp,'CachedProfilesData','__default__profile__');
  fs.mkdirSync(caches,{recursive:true});
  const entries = ['editorlm.editorlm','editorlm.office-open-xml-viewer','vscode.git'].map(id=>{
    const [publisher,name] = id.split('.');
    const manifest = {publisher,name,version:'1.2.3'};
    fs.mkdirSync(join(builtin,name),{recursive:true});
    fs.writeFileSync(join(builtin,name,'package.json'),JSON.stringify(manifest));
    return {identifier:{id},isValid:true,manifest};
  });
  const write = (name,result)=>fs.writeFileSync(join(caches,name),JSON.stringify({input:{type:0},result}));
  const verify = ()=>verifySystemCatalog(temp,builtin,'1.2.3');
  assert.throws(verify,/No recorded/);
  const second = 'extensions.builtin.he.cache';
  write('extensions.builtin.cache',entries);
  assert.throws(verify,/No recorded localized/);
  write(second,entries.slice(0,1));
  assert.throws(verify,/System catalog missing/);
  write(second,[...entries,entries[0]]);
  assert.throws(verify,/Duplicate/);
  write(second,[entries[0],{...entries[1],isValid:false},entries[2]]);
  assert.throws(verify,/invalid/);
  write(second,entries);
  assert.throws(()=>verifySystemCatalog(temp,builtin,'2.0.0'));
  assert.deepEqual(verify(),{installed:3,scans:2});
});
