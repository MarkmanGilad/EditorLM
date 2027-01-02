'use strict';
// Execute the actual controller up to its first component request by default. Electron,
// the OS event source and local credential storage are in-memory test doubles.
// The caller supplies only a loopback POST transport owned by this test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { runInNewContext } = require('node:vm');

const profiles = new WeakSet();
function profile() {
  const files = new Map(), vault = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(text) { const handle = randomUUID(); vault.set(handle, text); return handle; },
    decryptString(handle) { return vault.get(handle); },
  };
  const file = '/fixture/desktop-account.bin';
  const io = {
    existsSync: key => key.endsWith('/product-version.json') || files.has(key),
    readFileSync(key) {
      if (key.endsWith('/product-version.json')) return '{"version":"1.0.0"}';
      if (key.endsWith('/component-trust.json')) return '{"keys":{}}';
      if (!files.has(key)) throw Error('Empty profile');
      return files.get(key);
    },
    mkdirSync() {},
    writeFileSync: (key, value) => files.set(key, value),
    renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
    rmSync: key => files.delete(key),
  };
  const fixture = { io, safeStorage, saved: () => JSON.parse(safeStorage.decryptString(io.readFileSync(file))),
    close() { files.delete('/fixture/components-owner.json'); },
    clear() { files.clear(); vault.clear(); } };
  profiles.add(fixture);
  return fixture;
}

function controller(storage, {origin, publicKey, post, client, version, baseline = false}) {
  assert.ok(profiles.has(storage) && typeof baseline === 'boolean');
  if (version !== undefined || baseline || client || process.env.EDITORLM_TEST_LINKED_CLIENT==='1') {
    const current = require('../package-lock.json').version;
    const {previousRelease,privateTarget,linkedVersions} = require('../desktop/test/registration-versions.cjs');
    const selected=linkedVersions(current);
    if (selected) {
      const isBase=version===selected.base;
      assert.ok((isBase || version===selected.target) && baseline===(isBase && selected.target===current),
        'wrong QA controller or baseline');
    } else {
      assert.ok(baseline ? version===previousRelease(current) :
        version===current || (client && version===privateTarget(current)), 'wrong QA source version');
    }
  }
  const root = path.resolve(__dirname, baseline ? '../baseline/desktop/access' : '../desktop/access');
  const lease = require(path.join(root,'lease.cjs'));
  const app = Object.assign(new EventEmitter(), {
    getPath: () => '/fixture', getAppPath: () => '/app', requestSingleInstanceLock: () => true,
  });
  const proc = Object.assign(new EventEmitter(), {
    platform:'win32', env:{EDITORLM_SETUP_SIGN_IN:'1', EDITORLM_SETUP_AGENTS:'openai.chatgpt'}, argv:[], pid:42,
  });
  const calls = [], events = [], opened = [], grants = [];
  let exchange;
  const authorized = Promise.withResolvers();
  const browser = Promise.withResolvers();
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { mainFrame:{}, setWindowOpenHandler(){},
      send: (_name,_text,phase) => { events.push(phase); if (['failed','loginFailed','prepareFailed','subscription','signIn','unavailable'].includes(phase)) fail(); } });
    show() {}
    isDestroyed() { return false; }
    isMinimized() { return false; }
    isAlwaysOnTop() { return !!this.pinned; }
    setAlwaysOnTop(value) { this.pinned = value; }
    async loadFile() { this.webContents.emit('did-finish-load'); }
  }
  const io = version ? {...storage.io, readFileSync(name) {
    return name.endsWith('/product-version.json') ? JSON.stringify({version}) : storage.io.readFileSync(name);
  }} : storage.io;
  const modules = {
    electron: { app, BrowserWindow, safeStorage:storage.safeStorage, ipcMain:new EventEmitter(), powerMonitor:new EventEmitter(),
      shell:{ openExternal(url) { opened.push(url); browser.resolve(url); } } },
    'node:fs':io, 'node:crypto':require('node:crypto'), 'node:path':path.posix,
    './deployment.json': { origin, publicKey }, './lease.cjs':lease,
    './diagnostics.cjs': { diagnosticAction: () => () => {} },
    './inherited-git-config.cjs': {clearIncompleteGitConfig(){}},
    './agent-selection.cjs': require(path.join(root,'agent-selection.cjs')),
    './startup-timing.cjs': {startupTiming: () => ({ mark(event) { events.push(event); }, own() {} })},
    './updates.cjs': { components() {
      // No component, installer, provider or external program may start here.
      authorized.resolve();
      return new Promise(() => {});
    } },
  };
  for (const file of ['languages.js', 'entry-locale.cjs', 'account-text.js', 'update-text.js']) {
    const target = path.join(root, file);
    if (!baseline || fs.existsSync(target)) modules['./' + file] = require(target);
  }
  function fail() {
    browser.reject(Error('Controller start failed'));
    authorized.reject(Error('Controller authorization failed'));
  }
  // The driver observes completion explicitly, including failures in a later
  // phase. Never propagate a URL, code, identity or token into a diagnostic.
  browser.promise.catch(() => {}); authorized.promise.catch(() => {});
  const fetch = async (url, options) => {
    const route = new URL(url).pathname;
    assert.ok(['start','redeem','entitlement'].some(name => route === '/api/desktop/' + name));
    assert.ok(url === origin + route && options.method === 'POST' && options.redirect === 'error');
    calls.push(route.slice('/api/desktop/'.length));
    if (route.endsWith('/redeem')) exchange = JSON.parse(options.body);
    const response = await post(route, options);
    if (route.endsWith('/entitlement')) grants.push(response.status);
    return response;
  };
  // Only the additional QA case continues through the controller's broker.
  // Preserve the normal stopping point of the standalone registration probe.
  if (client) client.attach({app, proc, modules, BrowserWindow, root});
  const box = {exports:{}};
  const timers = new Set();
  const schedule = (handler, delay) => { const timer = setTimeout(handler, delay); timers.add(timer); return timer; };
  runInNewContext(fs.readFileSync(path.join(root, 'gate.cjs'), 'utf8'), {
    module:box, __dirname:root, process:proc, fetch, URL, AbortSignal, AbortController, global:{},
    setTimeout:schedule, clearTimeout, require:id => modules[id] || {},
  });
  void box.exports.unlock().then(() => { if (client) authorized.resolve(); }, fail);
  async function wait(promise) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Controller timeout')), 20000);
      })]);
    } finally { clearTimeout(timer); }
  }
  return {
    calls, opened, begin: () => wait(browser.promise),
    deliver: uri => app.emit('second-instance', {}, [uri]),
    async verify(userId) {
      await wait(authorized.promise);
      assert.ok(events.includes('authorized'));
      assert.deepEqual(grants, [200]);
      const saved = storage.saved();
      assert.ok(saved.userId === userId);
      assert.equal(saved.agentSelection, 'openai.chatgpt');
      assert.ok(saved.accessToken && saved.refreshToken && lease.leaseExpiry(saved.lease, publicKey, userId) > Date.now());
      assert.equal(lease.leaseExpiry(saved.lease, publicKey, randomUUID()), 0);
      return exchange;
    },
    close() {
      for (const timer of timers) clearTimeout(timer);
      app.emit('quit'); storage.close();
    },
  };
}
module.exports = {profile, controller};
