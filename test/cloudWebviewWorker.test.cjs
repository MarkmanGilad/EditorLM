'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm');
const { ensureWebviewWorker, installWorkerClaim, patchWorker } = require('../infrastructure/azure/cloud-idle-activity.cjs');
const native = require('./fixtures/cloudWebviewBootstrap.json');
const { awaitWebviewFrame, forwardWebviewBootstrap, observeWebviewStartup } = require('../infrastructure/azure/cloud-idle-activity.cjs');
const flush = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
const never = () => new Promise(() => {});

function outerStartup() {
  const timers = new Map(), failures = [], element = { isConnected: true };
  const view = { element, _messagePort: undefined, _disposed: false };
  const set = (fn, ms) => { const key = {}; timers.set(key, { fn, ms }); return key; };
  const scope = { setTimeout: set, setInterval: set,
    clearTimeout: key => timers.delete(key), clearInterval: key => timers.delete(key) };
  const cancel = observeWebviewStartup(scope, view, message => failures.push(message));
  const fire = ms => { for (const t of [...timers.values()]) if (t.ms === ms) t.fn(); };
  return { view, element, failures, timers, fire, cancel };
}

test('outer document that never signals native readiness reports an error within fifteen seconds', () => {
  const f = outerStartup();
  f.fire(100); assert.deepEqual(f.failures, []);
  f.fire(15000); assert.match(f.failures[0], /did not finish loading.*Reload/);
  assert.equal(f.view._messagePort, undefined, 'A timeout never invents native readiness');
  assert.equal(f.timers.size, 0); f.fire(15000); assert.equal(f.failures.length, 1);
});

test('native ready port before the deadline cancels startup observation', () => {
  for (const timer of [100, 15000]) {
    const f = outerStartup(); f.view._messagePort = {};
    f.fire(timer); assert.equal(f.timers.size, 0); assert.deepEqual(f.failures, []);
  }
});

test('disposed, detached and replaced outer documents cannot report stale startup failures', () => {
  for (const change of [f => { f.view._disposed = true; }, f => { f.element.isConnected = false; },
    f => { f.view.element = { isConnected: true }; }]) {
    const f = outerStartup(); change(f); f.fire(15000);
    assert.deepEqual(f.failures, []); assert.equal(f.timers.size, 0);
  }
});

test('disposing startup observation cancels both timers without inspecting extension content', () => {
  const f = outerStartup();
  Object.defineProperty(f.element, 'contentDocument', { get() { throw Error('must not inspect extension content'); } });
  f.fire(100); f.cancel(); f.fire(15000);
  assert.deepEqual(f.failures, []); assert.equal(f.timers.size, 0);
});

function fixture() {
  const location = new URL('https://new.example/pre/index.html?id=test');
  const path = 'service-worker.js?v=6&editorlm-webview=2', expected = new URL(path, location.href).href;
  const timers = new Map(), listeners = new Set();
  const active = { scriptURL: expected, state: 'activated', postMessage() {} };
  const registration = { scope: new URL('./', location.href).href, active, update: async () => registration };
  let registers = 0;
  const workers = { controller: active, getRegistration: async () => registration,
    register: async () => { registers++; return registration; },
    addEventListener: (name, fn) => { assert.equal(name, 'controllerchange'); listeners.add(fn); },
    removeEventListener: (name, fn) => listeners.delete(fn) };
  const set = (fn, ms, repeat = false) => { const id = {}; timers.set(id, { fn, ms, repeat }); return id; };
  const scope = { location, navigator: { serviceWorker: workers },
    setTimeout: (fn, ms) => set(fn, ms), clearTimeout: id => timers.delete(id),
    setInterval: (fn, ms) => set(fn, ms, true), clearInterval: id => timers.delete(id) };
  const fire = async ms => {
    await flush();
    for (const [id, timer] of [...timers]) if (timer.ms === ms) {
      if (!timer.repeat) timers.delete(id); timer.fn();
    }
    await flush();
  };
  const changed = () => { for (const fn of [...listeners]) fn(); };
  return { scope, path, expected, active, registration, workers, timers, listeners, fire, changed,
    run: () => ensureWebviewWorker(scope, path), registers: () => registers };
}

test('native pinned bootstrap remains blocked by update even with its expected controller; fixed bootstrap is bounded', async () => {
  const f = fixture(); f.registration.update = never;
  const context = { navigator: f.scope.navigator, disableServiceWorker: false, areServiceWorkersEnabled: () => true,
    expectedWorkerVersion: 6, searchParams: new URLSearchParams(), encodeURI, onElectron: false };
  const old = vm.runInNewContext(native.bootstrap + ';workerReady', context);
  let originalResolved = false; old.then(() => { originalResolved = true; });
  await flush(); assert.equal(originalResolved, false);
  const result = f.run(); await f.fire(3000); await result;
  assert.equal(originalResolved, false, 'The original wait is still unresolved');
  assert.equal(f.registers(), 1, 'Only the original bootstrap called register');
  assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);
});

test('matching registration avoids a queued register and still attempts update', async () => {
  const f = fixture(); let updates = 0;
  f.workers.register = () => { throw Error('unnecessary queued registration'); };
  f.registration.update = async () => { updates++; throw Error('offline update'); };
  await f.run(); assert.equal(updates, 1); assert.equal(f.timers.size, 0);
});

test('root PWA controller requires exact registration and explicit takeover', async () => {
  const f = fixture(); let claims = 0;
  f.workers.controller = { scriptURL: 'https://new.example/root-worker.js', state: 'activated' };
  f.workers.getRegistration = async () => ({ scope: 'https://new.example/', active: f.workers.controller });
  f.registration.update = () => { throw Error('First registration must not enqueue another update'); };
  f.active.postMessage = message => { assert.deepEqual(message, { channel: 'editorlm-claim-webview' }); claims++; f.workers.controller = f.active; f.changed(); };
  await f.run(); assert.equal(f.registers(), 1); assert.equal(claims, 1);
  assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);
});

test('the previous worker revision cannot be reused for bootstrap fetch recovery', async () => {
  const f = fixture();
  f.workers.getRegistration = async () => ({ scope: f.registration.scope,
    active: { scriptURL: f.expected.replace('webview=2', 'webview=1'), state: 'activated' } });
  await f.run(); assert.equal(f.registers(), 1);
});

test('lookup, first registration and controller acquisition all fail explicitly within their bounds', async () => {
  for (const stage of ['lookup', 'registration', 'controller']) {
    const f = fixture(); let delay = 10000;
    if (stage === 'lookup') { f.workers.getRegistration = never; delay = 2000; }
    if (stage === 'registration') { f.workers.getRegistration = async () => undefined; f.workers.register = never; }
    if (stage === 'controller') f.workers.controller = { scriptURL: 'https://new.example/foreign.js', state: 'activated' };
    const rejected = assert.rejects(f.run(), /timed out|Timed out/);
    await f.fire(delay); await rejected;
    assert.equal(f.timers.size, 0, stage); assert.equal(f.listeners.size, 0, stage);
  }
});

test('update failure cannot bless changed active bytes or a foreign registration scope', async () => {
  const f = fixture();
  f.registration.update = async () => { f.registration.active = { scriptURL: 'https://new.example/other.js' }; throw Error('update failed'); };
  await assert.rejects(f.run(), /no longer active/);
  const g = fixture(); g.workers.getRegistration = async () => undefined;
  g.registration.scope = 'https://new.example/';
  await assert.rejects(g.run(), /Unexpected.*scope/);
});

test('a matching but unactivated controller is never sufficient', async () => {
  const f = fixture(); f.workers.controller = { scriptURL: f.expected, state: 'activating' };
  const rejected = assert.rejects(f.run(), /Timed out/); await f.fire(10000); await rejected;
});

test('worker claim accepts only this origin and exact outer document paths', () => {
  let handler, claims = 0;
  const scope = { location: new URL('https://new.example/pre/service-worker.js?v=6'),
    addEventListener: (name, fn) => { assert.equal(name, 'message'); handler = fn; },
    clients: { claim: () => { claims++; return Promise.resolve(); } } };
  installWorkerClaim(scope);
  for (const path of ['/pre/', '/pre/index.html?id=x', '/pre/index-no-csp.html'])
    handler({ data: { channel: 'editorlm-claim-webview' }, source: { type: 'window', url: 'https://new.example' + path }, waitUntil() {} });
  assert.equal(claims, 3);
  for (const [type, url] of [['window', 'https://other.example/pre/index.html'], ['window', 'https://new.example/pre/fake.html'],
    ['window', 'https://new.example/pre/index.html/child'], ['worker', 'https://new.example/pre/index.html'], ['window', 'malformed']])
    handler({ data: { channel: 'editorlm-claim-webview' }, source: { type, url }, waitUntil() { throw Error('foreign claim'); } });
  assert.equal(claims, 3);
});

test('pinned worker patch is idempotent, syntactically valid and rejects unknown layout', () => {
  const patched = patchWorker(native.worker);
  assert.equal(patchWorker(patched), patched); new vm.Script(patched);
  assert.throws(() => patchWorker(native.worker.replace('sw.clients.claim()', 'unknown()')), /Unknown/);
});

function frameFixture() {
  const timers=new Map(), listeners=new Map(), documents=[], errors=[];
  const scope={location:new URL('https://new.example/pre/index.html?id=x'),
    setTimeout:(fn,ms)=>{const id={};timers.set(id,{fn,ms});return id;},
    clearTimeout:id=>timers.delete(id),
    setInterval:(fn,ms)=>{const id={};timers.set(id,{fn,ms});return id;},
    clearInterval:id=>timers.delete(id)};
  const doc={location:{href:'about:blank'},readyState:'complete'};
  const frame={src:'https://new.example/pre/fake.html?id=x',parentElement:{},contentDocument:doc,
    addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  let current=frame;
  return {scope,frame,doc,timers,listeners,documents,errors,
    replace:()=>{current={};},fire:ms=>{for(const t of [...timers.values()])if(t.ms===ms)t.fn();},
    run:()=>awaitWebviewFrame(scope,frame,()=>current,d=>documents.push(d),e=>errors.push(e))};
}

test('frame navigation completing without an initial-window DOMContentLoaded event is recovered once',()=>{
  const f=frameFixture();f.run();assert.equal(f.documents.length,0);
  f.doc.location.href=f.frame.src;f.doc.readyState='loading';f.fire(50);assert.equal(f.documents.length,0);
  f.doc.readyState='interactive';f.fire(50);f.fire(50);
  assert.deepEqual(f.documents,[f.doc]);assert.equal(f.errors.length,0);
  assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
});

test('already loaded frame and iframe element load both complete without depending on a Window listener',()=>{
  for(const early of [false,true]){
    const f=frameFixture();if(early)f.doc.location.href=f.frame.src;f.run();
    if(!early){f.doc.location.href=f.frame.src;f.listeners.get('load')();}
    assert.deepEqual(f.documents,[f.doc]);assert.equal(f.timers.size,0);
  }
});

test('foreign, unreadable and indefinitely loading documents time out without receiving extension HTML',()=>{
  for(const mode of ['foreign','unreadable','loading']){
    const f=frameFixture();
    if(mode==='foreign')f.doc.location.href='https://other.example/pre/fake.html?id=x';
    if(mode==='unreadable')Object.defineProperty(f.frame,'contentDocument',{get(){throw Error('denied');}});
    if(mode==='loading'){f.doc.location.href=f.frame.src;f.doc.readyState='loading';}
    f.run();f.fire(50);f.fire(10000);
    assert.equal(f.documents.length,0);assert.match(f.errors[0].message,/did not finish loading/);
    assert.equal(f.errors.length,1);assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
  }
});

test('superseded and detached frame waits are cancelled without reporting a stale error',()=>{
  for(const detached of [true,false]){
    const f=frameFixture();f.run();if(detached)f.frame.parentElement=null;else f.replace();
    f.fire(50);f.fire(10000);assert.equal(f.documents.length,0);assert.equal(f.errors.length,0);
    assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
  }
});

test('bootstrap fetch completes only the exact same-origin GET with the unchanged Request',()=>{
  const response=Promise.resolve({status:200}), requests=[], responses=[];
  const scope={location:new URL('https://new.example/pre/service-worker.js?v=6'),fetch:request=>{requests.push(request);return response;}};
  const request={url:'https://new.example/pre/fake.html?id=x&vscode-coi=3',method:'GET',credentials:'include'};
  assert.equal(forwardWebviewBootstrap(scope,{request,respondWith:value=>responses.push(value)}),true);
  assert.equal(requests[0],request);assert.equal(responses[0],response);
  for(const [url,method] of [['https://other.example/pre/fake.html','GET'],['https://new.example/pre/fake.html','POST'],
    ['https://new.example/pre/fake.html/extra','GET'],['https://new.example/pre/index.html','GET'],
    ['https://new.example/elsewhere/fake.html','GET'],['https://file.vscode-resource.example/file','GET']])
    assert.equal(forwardWebviewBootstrap(scope,{request:{url,method},respondWith(){throw Error('native routing changed');}}),false);
  assert.equal(requests.length,1);
});
