'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto'), vm = require('node:vm');
const { installBrowser, installPreload, patchWorkbench, patchPreload, strip,
  commandAnchor, webviewAnchor, declarationAnchor, frameAnchor, preloadAnchor,
  cacheAnchor, startupAnchor, assetPaths, prepareAssets } = require('../infrastructure/azure/cloud-idle-activity.cjs');
const nativeWebview = require('./fixtures/cloudWebviewBootstrap.json');
const workerPrefix = 'const disableServiceWorker=true;\n' + nativeWebview.bootstrap
  + "\n\t\t/**\n\t\t *  @type {import('../webviewMessages').WebviewHostMessaging}\n\t\t */\n"
  + 'function nativeFrameFixture(){' + nativeWebview.frameBootstrap + '}\n';

function fixture() {
  let now = 0;
  const events = new Map(), commands = new Map(), notices = new Set(), navigations = [];
  const document = { documentElement: { lang: 'en' }, body: { appendChild: node => notices.add(node) },
    createElement: () => { const node = { style: {}, setAttribute() {}, remove: () => notices.delete(node) }; return node; } };
  const scope = { crypto, document, location: { replace: url => navigations.push(url) }, performance: { now: () => now }, setTimeout, clearTimeout,
    addEventListener: (name, fn) => events.set(name, fn) };
  const browser = installBrowser(scope, { registerCommand: (name, fn) => commands.set(name, fn) });
  const sample = () => commands.get('_editorlm.cloudIdle.snapshot')(null, { nonce: crypto.randomUUID() });
  const hold = (receipt, holdId = 'b'.repeat(64)) => commands.get('_editorlm.cloudIdle.hold')(null,
    { nonce: crypto.randomUUID(), identity: receipt.identity, sequence: receipt.sequence, holdId });
  const release = (holdId = 'b'.repeat(64)) => commands.get('_editorlm.cloudIdle.release')(null, { holdId });
  const disconnect = (receipt, fields = {}) => commands.get('_editorlm.cloudIdle.disconnect')(null,
    { nonce: crypto.randomUUID(), identity: receipt.identity, sequence: receipt.sequence, holdId: 'b'.repeat(64),
      accountOrigin: 'https://new-account.editorlm.com', ...fields });
  return { scope, browser, sample, hold, release, disconnect, notices, navigations, events, at: value => { now = value; } };
}
function webview(f, options = {}) {
  const parentHandlers = new Map(), preloadHandlers = new Map(), events = new Map();
  let nested = false, pending = false, ready = 'complete', gone = false;
  const doc = { get readyState() { return ready; }, querySelectorAll: () => nested ? [{}] : [] };
  const win = { document: doc, addEventListener: (name, fn) => events.set(name, fn), removeEventListener: name => events.delete(name) };
  const frame = { contentDocument: doc, contentWindow: win };
  const messaging = { onMessage: (name, fn) => preloadHandlers.set(name, fn),
    postMessage: (name, data) => parentHandlers.get(name)?.(data) };
  const preload = installPreload(f.scope, messaging, () => gone ? undefined : frame, () => pending ? {} : undefined);
  const view = { on: (name, fn) => { parentHandlers.set(name, fn); return { dispose: () => parentHandlers.delete(name) }; },
    _send: async (name, data) => { if (options.fail) return false; preloadHandlers.get(name)?.(null, data); return true; } };
  const handle = f.browser.register(view);
  if (!options.unattached) preload.attach(win);
  return { view, handle, preload, events, win, parentHandlers, preloadHandlers,
    nested: value => { nested = value; }, pending: value => { pending = value; }, ready: value => { ready = value; }, gone: () => { gone = true; } };
}

test('native browser queries do not count as activity, trusted pointer/keyboard input does', async () => {
  const f = fixture();
  f.at(1_800_000); const a = await f.sample();
  assert.equal(a.known, true); assert.equal(a.idleForMs, 1_800_000);
  assert.deepEqual(Object.keys(a).sort(), ['holdId','holdRemainingMs','identity','idleForMs','known','nonce','schemaVersion','sequence']);
  f.events.get('input')({ isTrusted: false, data: 'private ignored content' });
  assert.equal((await f.sample()).sequence, a.sequence);
  f.events.get('pointerdown')({ isTrusted: true });
  assert.equal((await f.sample()).idleForMs, 0);
  f.at(2_700_000); assert.equal((await f.sample()).idleForMs, 900_000);
});

test('native webview port observes typing, mouse and paste without reading the payload', async () => {
  const f = fixture(), v = webview(f);
  const first = await f.sample(); assert.equal(first.known, true);
  f.at(1_800_000); assert.equal((await f.sample()).idleForMs, 1_800_000);
  for (const name of ['input','keydown','pointerdown','wheel','paste','drop']) {
    f.at(2_000_000); v.events.get(name)({ isTrusted: true, get data() { throw Error('must not read content'); } });
    const current = await f.sample(); assert.equal(current.idleForMs, 0); assert.equal(current.known, true);
  }
  const before = await f.sample();
  v.events.get('input')({ isTrusted: false }); assert.equal((await f.sample()).sequence, before.sequence);
  assert.equal(JSON.stringify(await f.sample()).includes('private'), false);
});

test('all webviews must be covered; pending, nested, unhooked, reloading and failed views are unknown', async () => {
  const f = fixture(), a = webview(f), b = webview(f);
  assert.equal((await f.sample()).known, true);
  for (const change of ['nested','pending']) {
    b[change](true); assert.equal((await f.sample()).known, false);
    b[change](false); assert.equal((await f.sample()).known, true);
  }
  b.ready('loading'); assert.equal((await f.sample()).known, false); b.ready('complete');
  const c = webview(f, { unattached: true }); assert.equal((await f.sample()).known, false);
  c.preload.attach(c.win); assert.equal((await f.sample()).known, true);
  const d = webview(f, { fail: true }); assert.equal((await f.sample()).known, false); d.handle.dispose();
  a.gone(); assert.equal((await f.sample()).known, false); a.handle.dispose();
  assert.equal((await f.sample()).known, true);
});

test('webview removal while a query is pending cannot produce a successful collection', async () => {
  const f = fixture(); let send;
  const view = { on: () => ({ dispose() {} }), _send: () => new Promise(resolve => { send = resolve; }) };
  const handle = f.browser.register(view), sample = f.sample();
  handle.dispose(); send(true); assert.equal((await sample).known, false);
});

test('old webview preload and unsolicited port replies cannot establish inactivity', async () => {
  const f = fixture(); let listener;
  f.browser.register({ on: (_name, fn) => { listener = fn; return { dispose() {} }; }, _send: async () => true });
  listener({ nonce: crypto.randomUUID(), identity: crypto.randomUUID(), sequence: 0, known: true });
  assert.equal((await f.sample()).known, false);
});

test('monotonic clock regressions stay unknown', async () => {
  const f = fixture(); f.at(100); assert.equal((await f.sample()).known, true);
  f.at(99); assert.equal((await f.sample()).known, false);
  f.at(101); assert.equal((await f.sample()).known, false);
});

test('workbench startup deadline uses native fatal handlers and leaves failed activity unknown', async () => {
  const f = fixture(), timers = new Map(), errors = [];
  const schedule = (fn, ms) => { const id = {}; timers.set(id, { fn, ms }); return id; };
  Object.assign(f.scope, { setTimeout: schedule, setInterval: schedule,
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id) });
  const handlers = new Map([['fatal-error', [message => errors.push(message)]]]);
  const view = { element: { isConnected: true }, _messageHandlers: handlers,
    on: () => ({ dispose() {} }), _send: async () => false };
  const handle = f.browser.register(view);
  f.browser.starting(view);
  const firstDeadline = [...timers.values()].find(t => t.ms === 15000).fn;
  f.browser.starting(view);
  firstDeadline();
  assert.equal(errors.length, 0, 'A superseded observer cannot report a stale failure');
  assert.equal(timers.size, 2);
  [...timers.values()].find(t => t.ms === 15000).fn();
  assert.match(errors[0].message, /did not finish loading/);
  assert.equal(errors.length, 1);
  assert.equal((await f.sample()).known, false, 'Failure never authorizes idle shutdown');
  assert.equal(view._messagePort, undefined);
  f.browser.starting(view);
  const disposedDeadline = [...timers.values()].find(t => t.ms === 15000).fn;
  handle.dispose(); disposedDeadline();
  assert.equal(timers.size, 0);
  assert.equal(errors.length, 1);
});

test('paired patches are idempotent, preserve inline CSP, and reject drift', () => {
  const browser = commandAnchor + '()=>{});class Webview{constructor(){' + webviewAnchor
    + 'g=>{}));}init(){' + startupAnchor + '"test");}}';
  const patched = patchWorkbench(browser);
  assert.equal(strip(patched), browser); assert.equal(patchWorkbench(patched), patched);
  new vm.Script(patched);
  const script = workerPrefix + '\n' + declarationAnchor + '};function hook(){' + frameAnchor
    + '}Promise.resolve().then(()=>{' + preloadAnchor + '});\n';
  const hash = data => crypto.createHash('sha256').update(data.replace(/\r\n?/g, '\n')).digest('base64');
  const html = '<meta content="script-src \'sha256-' + hash(script) + '\'">\n<script async type="module">' + script + '</script>';
  const changed = patchPreload(html);
  assert.equal(patchPreload(changed), changed);
  const source = changed.match(/<script async type="module">([\s\S]*?)<\/script>/)[1];
  assert.ok(changed.includes("'sha256-" + hash(source) + "'")); new vm.Script(source);
  assert.throws(() => patchPreload(html.replace(hash(script), 'wrong')), /CSP/);
  assert.throws(() => patchWorkbench(browser + commandAnchor), /anchor/);
  assert.throws(() => patchWorkbench(browser.replace(startupAnchor, 'unknown(')), /STARTUP anchor/);
  assert.throws(() => patchPreload(html.replace(frameAnchor, '')), /CSP/);
});

test('preload declaration is visible to the existing load closure after native readiness', async () => {
  const script = `
    ${workerPrefix}
    ${declarationAnchor}
      onMessage(){} signalReady(){hook();} postMessage(){}
    };
    function getActiveFrame(){} function getPendingFrame(){}
    function hook(){const contentWindow=win;${frameAnchor}}
    Promise.resolve().then(()=>{${preloadAnchor}});
  `;
  const hash = crypto.createHash('sha256').update(script).digest('base64');
  const html = `<meta content="script-src 'sha256-${hash}'"><script async type="module">${script}</script>`;
  const patched = patchPreload(html).match(/<script async type="module">([\s\S]*?)<\/script>/)[1];
  const events = new Set();
  const scope = { crypto, win: { document: {}, addEventListener: name => events.add(name), removeEventListener: name => events.delete(name) }, handleInnerClick() {} };
  await vm.runInNewContext(patched, scope);
  assert.ok(events.has('pointerdown')); assert.ok(events.has('input')); assert.ok(events.has('click'));
});

function assetFixture() {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editorlm-idle-assets-'));
  const sha = data => crypto.createHash('sha256').update(data).digest('hex');
  const workbench = commandAnchor + '()=>{});class Webview{constructor(){' + webviewAnchor
    + 'g=>{}));}init(){const r={};' + cacheAnchor + ',this.element.setAttribute("src",a);return a;}}';
  const script = workerPrefix + '\n' + declarationAnchor + '};function hook(){' + frameAnchor
    + '}Promise.resolve().then(()=>{' + preloadAnchor + '});\n';
  const shell = '<script src="workbench.js?editorlmRtl=' + sha(workbench) + '"></script>';
  const preHash = crypto.createHash('sha256').update(script).digest('base64');
  const originals = {
    'product.json': JSON.stringify({ commit: 'ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf' }),
    [assetPaths.workbench]: workbench, [assetPaths.shell]: shell,
    [assetPaths.preload]: `<meta content="script-src 'sha256-${preHash}'"><script async type="module">${script}</script>`,
    [assetPaths.worker]: nativeWebview.worker,
    [assetPaths.rtlReceipt]: JSON.stringify({ version: 1, rtlScript: 'retained', files: {
      'workbench.js': { original: 'historical', patched: sha(workbench) },
      'workbench.html': { original: 'historical', patched: sha(shell) },
    } }),
  };
  const write = values => { for (const [name, text] of Object.entries(values)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text);
  } };
  write(originals);
  return { root, originals, write, sha, read: name => fs.readFileSync(path.join(root, name), 'utf8'),
    dispose: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('paired preparation returns a verified complete asset set without modifying its input', () => {
  const f = assetFixture();
  try {
    const result = prepareAssets(f.root);
    assert.deepEqual(Object.keys(result).sort(), Object.values(assetPaths).sort());
    for (const [name, text] of Object.entries(f.originals)) assert.equal(f.read(name), text);
    const preHash = f.sha(result[assetPaths.preload]), workHash = f.sha(result[assetPaths.workbench]);
    assert.ok(result[assetPaths.workbench].includes('r.editorlmIdle="' + preHash + '";'));
    assert.ok(result[assetPaths.shell].includes('workbench.js?editorlmRtl=' + workHash));
    const rtl = JSON.parse(result[assetPaths.rtlReceipt]);
    assert.equal(rtl.rtlScript, 'retained'); assert.equal(rtl.files['workbench.js'].patched, workHash);
    const receipt = JSON.parse(result[assetPaths.idleReceipt]);
    for (const [name, hash] of Object.entries(receipt.files)) assert.equal(f.sha(result[name]), hash);
    f.write(result); assert.deepEqual(prepareAssets(f.root), result, 'Rebuilding the same candidate is idempotent');
    f.write({ [assetPaths.preload]: result[assetPaths.preload] + '<!-- unexpected -->' });
    assert.throws(() => prepareAssets(f.root), /receipt mismatch/);
  } finally { f.dispose(); }
});

test('invalid source bytes or script policy cannot produce a partial browser candidate', () => {
  const f = assetFixture();
  try {
    f.write({ [assetPaths.workbench]: f.originals[assetPaths.workbench] + 'unknown edit' });
    assert.throws(() => prepareAssets(f.root), /outside verified patch/);
    f.write(f.originals);
    f.write({ [assetPaths.preload]: f.originals[assetPaths.preload].replace('sha256-', 'sha384-') });
    assert.throws(() => prepareAssets(f.root), /CSP mismatch/);
    assert.equal(f.read(assetPaths.workbench), f.originals[assetPaths.workbench]);
    f.write(f.originals); f.write({ 'product.json': '{"commit":"unreviewed"}' });
    assert.throws(() => prepareAssets(f.root), /Unknown browser/);
  } finally { f.dispose(); }
});

function trustedEvent(type) {
  return { type, isTrusted: true, cancelable: true, prevented: false, stopped: false,
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; },
    get data() { throw Error('Input content is private'); } };
}

test('all native inputs are fenced before save, with a visible notice and a non-renewable lease', async () => {
  const f = fixture(), a = webview(f), b = webview(f);
  const before = await f.sample(); f.at(100);
  const held = await f.hold(before);
  assert.equal(held.known, true); assert.equal(held.holdId, 'b'.repeat(64));
  assert.equal(held.sequence, before.sequence); assert.equal(f.notices.size, 1);
  f.at(5000);
  const replay = await f.hold(held);
  assert.equal(replay.holdRemainingMs, 10100, 'Replay cannot extend input lock');
  assert.equal((await f.hold(held, 'c'.repeat(64))).known, false);
  assert.equal(f.release('c'.repeat(64)), false); assert.equal(f.notices.size, 1);
  for (const events of [f.events, a.events, b.events]) {
    for (const type of ['keydown', 'beforeinput', 'paste', 'drop', 'click']) {
      const e = trustedEvent(type); events.get(type)(e);
      assert.equal(e.prevented, true); assert.equal(e.stopped, true);
    }
  }
  assert.ok((await f.sample()).sequence > held.sequence, 'Input attempts invalidate old readiness');
  f.release(); assert.equal(f.notices.size, 0);
  for (const events of [f.events, a.events, b.events]) {
    const e = trustedEvent('beforeinput'); events.get('beforeinput')(e); assert.equal(e.prevented, false);
  }
});

test('new input before acquire, IME composition and unknown views cannot produce a held receipt', async () => {
  for (const mode of ['native', 'webview', 'composition', 'unknown']) {
    const f = fixture(), v = webview(f), before = await f.sample();
    if (mode === 'native') f.events.get('beforeinput')(trustedEvent('beforeinput'));
    if (mode === 'webview') v.events.get('beforeinput')(trustedEvent('beforeinput'));
    if (mode === 'composition') v.events.get('compositionstart')(trustedEvent('compositionstart'));
    if (mode === 'unknown') v.nested(true);
    assert.equal((await f.hold(before)).known, false, mode);
    assert.equal(f.notices.size, 0, mode);
    const e = trustedEvent('beforeinput'); v.events.get('beforeinput')(e); assert.equal(e.prevented, false, mode);
  }
});

test('cancellation rejects delayed acquires, and expiry restores all editing without the extension host', async () => {
  const f = fixture(), v = webview(f), before = await f.sample();
  f.release(); assert.equal((await f.hold(before)).known, false, 'Cancelled command arriving late is rejected');
  const latest = await f.sample(); const held = await f.hold(latest); assert.equal(held.known, true);
  f.at(15000); const after = await f.sample();
  assert.equal(after.holdId, null); assert.equal(after.holdRemainingMs, 0); assert.equal(f.notices.size, 0);
  const e = trustedEvent('beforeinput'); v.events.get('beforeinput')(e); assert.equal(e.prevented, false);
});

test('cancellation delivered before a delayed webview hold prevents that late lock too', async () => {
  const f = fixture(), v = webview(f); const before = await f.sample();
  const send = v.view._send; let deliver;
  v.view._send = async (name, request) => {
    if (name === 'editorlm-idle-hold') { deliver = () => send(name, request); return true; }
    return send(name, request);
  };
  const held = f.hold(before); f.release(); await deliver();
  assert.equal((await held).known, false); assert.equal(f.notices.size, 0);
  const e = trustedEvent('beforeinput'); v.events.get('beforeinput')(e); assert.equal(e.prevented, false);
});


test('input leases release from their own timers when every controller stops polling', async () => {
  const f = fixture(), v = webview(f), before = await f.sample();
  const timers = [], original = f.scope.setTimeout;
  f.scope.setTimeout = (callback, delay) => {
    if (delay === 15000) { timers.push(callback); return undefined; }
    return original(callback, delay);
  };
  assert.equal((await f.hold(before)).known, true); assert.equal(timers.length, 2);
  timers.forEach(callback => callback());
  assert.equal(f.notices.size, 0);
  for (const events of [f.events, v.events]) {
    const e = trustedEvent('beforeinput'); events.get('beforeinput')(e); assert.equal(e.prevented, false);
  }
});


test('native disconnect requests navigation only while the same saved-input hold is current', async () => {
  const f = fixture(); webview(f); const before = await f.sample();
  assert.equal((await f.disconnect(before)).requested, false); assert.deepEqual(f.navigations, []);
  const held = await f.hold(before); assert.equal(held.known, true);
  const requested = await f.disconnect(held);
  assert.equal(requested.requested, true);
  assert.deepEqual(f.navigations, ['https://new-account.editorlm.com/account']);
  assert.equal(f.notices.size, 1, 'Navigation may be vetoed: retain the bounded input lease until observed closure');
  f.release();
});

test('new webview input, expiry, foreign holds and unobserved frames cancel native navigation', async () => {
  for (const mode of ['input', 'expiry', 'foreign', 'unknown']) {
    const f = fixture(), v = webview(f); const held = await f.hold(await f.sample());
    if (mode === 'input') v.events.get('beforeinput')(trustedEvent('beforeinput'));
    if (mode === 'expiry') f.at(15000);
    if (mode === 'unknown') v.pending(true);
    const result = await f.disconnect(held, mode === 'foreign' ? { holdId: 'c'.repeat(64) } : {});
    assert.equal(result.requested, false, mode); assert.deepEqual(f.navigations, [], mode);
    f.release();
  }
});

test('disconnect cannot navigate to a customer URL, legacy account site or injected path', async () => {
  const f = fixture(), held = await f.hold(await f.sample());
  for (const accountOrigin of ['https://example.com', 'http://new-account.editorlm.com', 'https://app.editorlm.com',
    'https://new-account.editorlm.com/path', 'https://new-account.editorlm.com?next=private',
    'https://new-account.editorlm.com:443', 'https://name:secret@new-account.editorlm.com',
    'https://test-workspaces.editorlm.com', 'https://x.test-workspaces.editorlm.com']) {
    await assert.rejects(f.disconnect(held, { accountOrigin }), /destination_invalid/);
  }
  assert.deepEqual(f.navigations, []); f.release();
});
