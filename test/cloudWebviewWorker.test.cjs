'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), vm = require('node:vm');
const { ensureWebviewWorker, installWorkerClaim, patchWorker } = require('../infrastructure/azure/cloud-idle-activity.cjs');
const native = require('./fixtures/cloudWebviewBootstrap.json');
const flush = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
const never = () => new Promise(() => {});

function fixture() {
  const location = new URL('https://new.example/pre/index.html?id=test');
  const path = 'service-worker.js?v=6&editorlm-webview=1', expected = new URL(path, location.href).href;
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

test('a different worker query cannot reuse the existing registration', async () => {
  const f = fixture();
  f.workers.getRegistration = async () => ({ scope: f.registration.scope,
    active: { scriptURL: f.expected.replace('webview=1', 'webview=0'), state: 'activated' } });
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
