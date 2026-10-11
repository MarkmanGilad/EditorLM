'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const adapter = require('../infrastructure/azure/cloud-claude-login.cjs');
const fixture = process.env.EDITORLM_CLAUDE_LOGIN_FIXTURE;
function flow(text) {
  const start = text.indexOf('async loginViaQuery('), end = text.indexOf('async logout(){', start);
  const Controller = vm.runInNewContext('(class {' + text.slice(start, end) + '})', { xF: (promise, signal) => signal.aborted ? Promise.reject(new Error('Aborted')) : promise, vD: (promise, signal) => signal.aborted ? Promise.reject(new Error('Aborted')) : promise, tX: Error, cX: Error, lX: Error, Error, Promise });
  return new Controller();
}
test('unknown Claude bundles fail closed', () => assert.throws(() => adapter.patch('await xF(this.openURL(W),Q)'), /Unknown pinned/));
test('cloud opens the native manual URL and completes authentication using upstream status', { skip: !fixture }, async () => {
  const original = fs.readFileSync(fixture, 'utf8'), patched = adapter.patch(original);
  assert.equal(adapter.strip(patched), original); assert.equal(adapter.patch(patched), patched);
  const controller = flow(patched), opened = [], delivered = [], calls = [];
  controller.openURL = async url => opened.push(url); controller.sendAuthUrl = (id, pending) => delivered.push([id, pending.manualUrl]);
  controller.invalidateConfigCache = () => calls.push('invalidate'); controller.refreshCliAuthStatus = async () => ({ account: 'test' });
  controller.onLoginComplete = () => calls.push('complete'); controller.authManager = { statusForWebview: status => status }; controller.logger = { warn: assert.fail };
  const query = { claudeAuthenticate: async personal => { assert.equal(personal, true); return { manualUrl: 'https://claude.ai/oauth/code', automaticUrl: 'http://localhost:1234/' }; }, claudeOAuthWaitForCompletion: () => Promise.resolve() };
  const pending = { waitingForUrl: ['test-request'] };
  assert.equal((await controller.loginViaQuery(query, 'claudeai', new AbortController().signal, pending)).account, 'test');
  assert.deepEqual(opened, ['https://claude.ai/oauth/code']); assert.deepEqual(delivered, [['test-request', 'https://claude.ai/oauth/code']]);
  assert.deepEqual(calls, ['invalidate','complete']); assert.equal(controller.activeOAuthQuery, null);
});
test('cancelled native request opens no browser and clears active query', { skip: !fixture }, async () => {
  const controller = flow(adapter.patch(fs.readFileSync(fixture, 'utf8'))), abort = new AbortController();
  abort.abort(); controller.openURL = assert.fail;
  const query = { claudeAuthenticate: async () => ({ manualUrl: 'manual', automaticUrl: 'loopback' }) };
  await assert.rejects(controller.loginViaQuery(query, 'claudeai', abort.signal, { waitingForUrl: [] }), /Aborted/);
  assert.equal(controller.activeOAuthQuery, null);
});

test('pinned Claude cloud installation validates and updates its asset manifest idempotently', { skip: !fixture }, () => {
  const os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-claude-login-')), file = path.join(root, adapter.relative);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), 'package.json'), JSON.stringify({ publisher: 'Anthropic', name: 'claude-code', version: '2.1.292' }));
    const original = fs.readFileSync(fixture); fs.writeFileSync(file, original);
    fs.writeFileSync(path.join(root, 'asset-manifest.json'), JSON.stringify([{ path: adapter.relative, sha256: crypto.createHash('sha256').update(original).digest('hex'), bytes: original.length }]));
    assert.equal(adapter.prepare(root).method, 'native-manual-code');
    assert.equal(adapter.prepare(root).changed, false);
    assert.equal(adapter.strip(fs.readFileSync(file, 'utf8')), original.toString());
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const modernFixture = process.env.EDITORLM_CLAUDE_NEW_LOGIN_FIXTURE;
test('Claude 2.1.294 retains manual authentication and rejects a mismatched registered version', { skip: !modernFixture }, async () => {
  const os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
  const original = fs.readFileSync(modernFixture, 'utf8'), patched = adapter.patch(original);
  assert.equal(adapter.strip(patched), original); assert.equal(adapter.patch(patched), patched);
  const controller = flow(patched), opened = [];
  controller.openURL = async url => opened.push(url); controller.sendAuthUrl = () => {};
  controller.invalidateConfigCache = () => {}; controller.refreshCliAuthStatus = async () => ({ account: 'test-only' });
  controller.onLoginComplete = () => {}; controller.authManager = { statusForWebview: status => status }; controller.logger = { warn: assert.fail };
  const query = { claudeAuthenticate: async () => ({ manualUrl: 'https://claude.ai/oauth/code', automaticUrl: 'http://localhost:1234/' }), claudeOAuthWaitForCompletion: () => Promise.resolve() };
  await controller.loginViaQuery(query, 'claudeai', new AbortController().signal, { waitingForUrl: [] });
  assert.deepEqual(opened, ['https://claude.ai/oauth/code']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-claude-new-'));
  const release = adapter.releases.find(r => r.version === '2.1.294'), file = path.join(root, release.relative);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, original);
    fs.writeFileSync(path.join(path.dirname(file), 'package.json'), JSON.stringify({ publisher: 'Anthropic', name: 'claude-code', version: '2.1.294' }));
    fs.writeFileSync(path.join(root, 'extensions-manifest.json'), JSON.stringify([{ id: 'anthropic.claude-code', version: '2.1.294' }]));
    fs.writeFileSync(path.join(root, 'asset-manifest.json'), JSON.stringify([{ path: release.relative, sha256: crypto.createHash('sha256').update(original).digest('hex'), bytes: Buffer.byteLength(original) }]));
    assert.equal(adapter.prepare(root).version, '2.1.294'); assert.equal(adapter.prepare(root).changed, false);
    fs.writeFileSync(path.join(root, 'extensions-manifest.json'), JSON.stringify([{ id: 'anthropic.claude-code', version: '9.9.9' }]));
    assert.throws(() => adapter.prepare(root), /Unknown registered/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const latestFixture = process.env.EDITORLM_CLAUDE_OCT9_LOGIN_FIXTURE;
test('Claude 2.1.295 opens only manual URL and preserves the native completion and cancellation', {skip:!latestFixture},async()=>{
 const original=fs.readFileSync(latestFixture,'utf8'),patched=adapter.patch(original);assert.equal(adapter.strip(patched),original);assert.equal(adapter.patch(patched),patched);
 const controller=flow(patched),opened=[],delivered=[];controller.openURL=async u=>opened.push(u);controller.sendAuthUrl=(id,p)=>delivered.push(p.manualUrl);
 controller.invalidateConfigCache=()=>{};controller.refreshCliAuthStatus=async()=>({account:'fixture-only'});controller.onLoginComplete=()=>{};controller.authManager={statusForWebview:s=>s};controller.logger={warn:assert.fail};
 const query={claudeAuthenticate:async()=>({manualUrl:'https://claude.ai/oauth/code',automaticUrl:'http://localhost:1234/'}),claudeOAuthWaitForCompletion:()=>Promise.resolve()};
 const result=await controller.loginViaQuery(query,'claudeai',new AbortController().signal,{waitingForUrl:['test']});assert.equal(result.account,'fixture-only');assert.deepEqual(opened,['https://claude.ai/oauth/code']);assert.deepEqual(delivered,['https://claude.ai/oauth/code']);
 const abort=new AbortController();abort.abort();controller.openURL=assert.fail;await assert.rejects(controller.loginViaQuery(query,'claudeai',abort.signal,{waitingForUrl:[]}),/Aborted/);assert.equal(controller.activeOAuthQuery,null);
});
