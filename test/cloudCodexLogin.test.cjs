'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const adapter = require('../infrastructure/azure/cloud-codex-login.cjs');
const fixture = process.env.EDITORLM_CODEX_LOGIN_FIXTURE;
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function nativeLogin(text, active = null, copilot = false) {
  const modern = text.includes('function Ke(){');
  const source = modern ? text.slice(text.indexOf('function Ke(){'), text.indexOf('function qe(')) : text.slice(text.indexOf('function Ie(){'), text.indexOf('function Le('));
  const states = [], calls = [], scope = { get: () => ({ warning: message => calls.push(['error', message]) }) };
  const sandbox = {
    AbortController, Symbol, Error, window: {},
    Z: { c: n => Array(n).fill(Symbol.for('react.memo_cache_sentinel')) },
    Q: { useState: initial => { const index = states.length; states.push(index === 0 ? active : initial); return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }]; }, useRef: () => ({ current: null }), useEffect() {} },
    $: { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' },
    s: () => scope, ue: () => () => calls.push(['refresh']), a: () => route => calls.push(['navigate', route]),
    c: () => ({ formatMessage: ({ defaultMessage }) => defaultMessage }), de: () => copilot, te: () => ({ data: copilot }),
    ve: async ({ signal }) => { calls.push(['device', signal]); return { verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'test-code', completion: Promise.resolve({ success: true }) }; },
    xe: async () => { throw Error('Loopback login must not be called'); },
    ce: value => calls.push(['open', value.href]), r: value => String(value),
  };
  // JSX component identities and unused handler dependencies from the pinned module.
  for (const name of ['ae','fe','Re','ze','qe','Ve','Ue','We','m','ge','Ee','He','Me','Ne','je','O','k','ee','Ce','be','se','le','Qe','Xe','Ze']) sandbox[name] ??= function () {};
  if (modern) Object.assign(sandbox, { f: () => scope, T: sandbox.ue, n: () => null, s: sandbox.a, S: () => copilot, pe: () => ({ data: copilot }), v: sandbox.ve, E: sandbox.xe, ne: sandbox.ce, F: sandbox.r });
  if (text.includes('let W=U,G=')) Object.assign(sandbox, { c: () => scope, ae: sandbox.ue, s: () => null, f: sandbox.a, i: sandbox.c, ce: () => copilot, me: () => ({data:copilot}), ee: sandbox.ve, D: sandbox.xe, y: sandbox.ce, F: sandbox.r });
  for (;;) {
    try { const tree = vm.runInNewContext(source + ';' + (modern ? 'Ke' : 'Ie') + '()', sandbox); return { tree, calls, states, sandbox }; }
    catch (error) {
      const missing = /^([A-Za-z_$][\w$]*) is not defined$/.exec(error.message);
      if (!missing || missing[1] in sandbox) throw error;
      sandbox[missing[1]] = function () {};
      states.length = 0; calls.length = 0;
    }
  }
}
function find(tree, predicate) {
  if (!tree || typeof tree !== 'object') return;
  if (predicate(tree)) return tree;
  for (const child of [tree.props?.children].flat(Infinity)) { const match = find(child, predicate); if (match) return match; }
}
test('unknown login bundles are rejected', () => assert.throws(() => adapter.patch('let I=F,L;'), /Unknown pinned/));
test('primary native button starts device login, opens official page and completes onboarding', { skip: !fixture }, async () => {
  const original = fs.readFileSync(fixture, 'utf8'), patched = adapter.patch(original);
  assert.equal(adapter.strip(patched), original);
  assert.equal(adapter.patch(patched), patched);
  const originalUi = nativeLogin(original), patchedUi = nativeLogin(patched);
  const primary = find(patchedUi.tree, node => typeof node.props?.handleChatGptSignIn === 'function');
  assert.ok(primary);
  await primary.props.handleChatGptSignIn();
  assert.deepEqual(patchedUi.calls.map(call => call[0]), ['device', 'open', 'refresh', 'navigate']);
  assert.equal(patchedUi.calls[1][1], 'https://auth.openai.com/codex/device');
  assert.equal(patchedUi.calls[3][1], '/first-run');
  assert.equal(patchedUi.states[0], null);
  const originalPrimary = find(originalUi.tree, node => typeof node.props?.handleChatGptSignIn === 'function');
  await originalPrimary.props.handleChatGptSignIn();
  assert.ok(originalUi.calls.some(call => call[0] === 'error'));
});
test('only device sign-in is visible even when native Copilot login is available', { skip: !fixture }, () => {
  for (const copilot of [false, true]) {
    const ui = nativeLogin(adapter.patch(fs.readFileSync(fixture, 'utf8')), null, copilot);
    assert.ok(find(ui.tree, node => typeof node.props?.handleChatGptSignIn === 'function'));
    for (const component of ['ze', 'Ue', 'Ve', 'Be', 'We']) {
      assert.equal(find(ui.tree, node => node.type === ui.sandbox[component]), undefined, component);
    }
  }
});
test('primary button cancels a pending native sign-in without starting another login', { skip: !fixture }, async () => {
  const active = { abortController: new AbortController(), kind: 'deviceCode' };
  const ui = nativeLogin(adapter.patch(fs.readFileSync(fixture, 'utf8')), active);
  const button = find(ui.tree, node => typeof node.props?.handleChatGptSignIn === 'function');
  // Pending UI shows the native device card; its cancel action is the same handler.
  const card = find(ui.tree, node => typeof node.props?.onCancel === 'function');
  await (button?.props.handleChatGptSignIn ?? card?.props.onCancel)();
  assert.equal(active.abortController.signal.aborted, true);
  assert.equal(ui.states[0], null);
  assert.equal(ui.calls.length, 0);
});
test('installation validates identity/manifest, preserves unrelated assets, repeats and rolls back failed writes', { skip: !fixture }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-cloud-login-'));
  const file = path.join(root, adapter.relative), original = fs.readFileSync(fixture), manifestFile = path.join(root, 'asset-manifest.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const packageFile = path.join(root, 'extensions/openai.chatgpt-26.5908.31748/package.json');
    fs.writeFileSync(packageFile, JSON.stringify({ publisher: 'openai', name: 'chatgpt', version: '26.5908.31748' }));
    fs.writeFileSync(file, original);
    const manifest = JSON.stringify([{ path: adapter.relative, sha256: digest(original), bytes: original.length }, { path: 'unrelated', sha256: 'retained' }]);
    fs.writeFileSync(manifestFile, manifest);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => { if (to === manifestFile && fs.readFileSync(file).equals(original) === false) throw Error('write fault'); return rename(from, to); };
    try { assert.throws(() => adapter.prepare(root), /write fault/); } finally { fs.renameSync = rename; }
    assert.deepEqual(fs.readFileSync(file), original); assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifest);
    assert.equal(adapter.prepare(root).changed, true); assert.equal(adapter.prepare(root).changed, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(manifestFile))[1], { path: 'unrelated', sha256: 'retained' });
    fs.appendFileSync(file, ' ');
    assert.throws(() => adapter.prepare(root), /Unknown pinned/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

const modernFixture = process.env.EDITORLM_CODEX_NEW_LOGIN_FIXTURE;
test('new stable Codex keeps device-only sign-in, completion and cancellation', { skip: !modernFixture }, async () => {
  const original = fs.readFileSync(modernFixture, 'utf8'), patched = adapter.patch(original);
  assert.equal(adapter.strip(patched), original); assert.equal(adapter.patch(patched), patched);
  for (const copilot of [false, true]) {
    const ui = nativeLogin(patched, null, copilot);
    const button = find(ui.tree, node => typeof node.props?.handleChatGptSignIn === 'function');
    assert.ok(button);
    assert.equal(find(ui.tree, node => typeof node.props?.handleCopilotSignIn === 'function'), undefined);
    assert.equal(find(ui.tree, node => typeof node.props?.setIsApiKeySignInVisible === 'function'), undefined);
    assert.equal(find(ui.tree, node => typeof node.props?.onToggle === 'function'), undefined);
    await button.props.handleChatGptSignIn();
    assert.deepEqual(ui.calls.map(call => call[0]), ['device','open','refresh','navigate']);
  }
  const active = { abortController: new AbortController(), kind: 'deviceCode' }, ui = nativeLogin(patched, active);
  await find(ui.tree, node => typeof node.props?.onCancel === 'function').props.onCancel();
  assert.equal(active.abortController.signal.aborted, true);
});

const latestFixture = process.env.EDITORLM_CODEX_OCT9_LOGIN_FIXTURE;
test('Codex 26.1007 device-only flow completes, cancels and rejects a version/bundle mismatch', {skip:!latestFixture}, async()=>{
 const original=fs.readFileSync(latestFixture,'utf8'),patched=adapter.patch(original);
 assert.equal(adapter.strip(patched),original);assert.equal(adapter.patch(patched),patched);
 for(const copilot of [false,true]) {
  const ui=nativeLogin(patched,null,copilot),button=find(ui.tree,node=>typeof node.props?.handleChatGptSignIn==='function');
  assert.ok(button);await button.props.handleChatGptSignIn();assert.deepEqual(ui.calls.map(c=>c[0]),['device','open','refresh','navigate']);
  assert.equal(ui.calls[1][1],'https://auth.openai.com/codex/device');
  for(const name of ['$e','Ze','Xe','Ye'])assert.equal(find(ui.tree,node=>node.type===ui.sandbox[name]),undefined);
 }
 const active={abortController:new AbortController(),kind:'deviceCode'},ui=nativeLogin(patched,active);
 const card=find(ui.tree,node=>typeof node.props?.onCancel==='function'),button=find(ui.tree,node=>typeof node.props?.handleChatGptSignIn==='function');
 await (card?.props.onCancel??button.props.handleChatGptSignIn)();assert.equal(active.abortController.signal.aborted,true);assert.equal(ui.calls.length,0);
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'editorlm-codex-oct9-')),release=adapter.releases.find(r=>r.version==='26.1007.21434'),file=path.join(root,release.relative);
 try {
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,original);
  const packageFile=path.join(root,'extensions/openai.chatgpt-'+release.version+'/package.json');fs.writeFileSync(packageFile,JSON.stringify({publisher:'openai',name:'chatgpt',version:release.version}));
  fs.writeFileSync(path.join(root,'extensions-manifest.json'),JSON.stringify([{id:'openai.chatgpt',version:release.version}]));
  fs.writeFileSync(path.join(root,'asset-manifest.json'),JSON.stringify([{path:release.relative,sha256:digest(original),bytes:Buffer.byteLength(original)}]));
  assert.equal(adapter.prepare(root).method,'native-device-code');assert.equal(adapter.prepare(root).changed,false);
  if (process.env.EDITORLM_CODEX_NEW_LOGIN_FIXTURE) {
    const prior=fs.readFileSync(process.env.EDITORLM_CODEX_NEW_LOGIN_FIXTURE);fs.writeFileSync(file,prior);
    fs.writeFileSync(path.join(root,'asset-manifest.json'),JSON.stringify([{path:release.relative,sha256:digest(prior),bytes:prior.length}]));
    assert.throws(()=>adapter.prepare(root),/Codex version and login bundle disagree/);assert.deepEqual(fs.readFileSync(file),prior);
  }
  fs.writeFileSync(packageFile,JSON.stringify({publisher:'openai',name:'chatgpt',version:'unknown'}));assert.throws(()=>adapter.prepare(root),/Unknown cloud agent/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
