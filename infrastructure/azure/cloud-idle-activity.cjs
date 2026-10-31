'use strict';
const crypto = require('node:crypto');
const marker = /\/\*EDITORLM-IDLE-[A-Z]+\*\/[\s\S]*?\/\*EDITORLM-IDLE-END\*\//g;
const commandAnchor = 'qe.registerCommand("_workbench.revertAllDirty",';
const webviewAnchor = 'this._register(this.on("did-keydown",';
const preloadAnchor = 'hostMessaging.signalReady();';
const declarationAnchor = 'const hostMessaging = new class HostMessaging {';
const frameAnchor = "contentWindow.addEventListener('click', handleInnerClick);";
const cacheAnchor = 'let a=new URLSearchParams(r).toString();this.perfMark("init/set-src")';
const startupAnchor = 'this.perfMark("init/set-src"),this.element.setAttribute("src",';
const assetPaths = Object.freeze({
  workbench: 'out/vs/code/browser/workbench/workbench.js',
  shell: 'out/vs/code/browser/workbench/workbench.html',
  preload: 'out/vs/workbench/contrib/webview/browser/pre/index.html',
  worker: 'out/vs/workbench/contrib/webview/browser/pre/service-worker.js',
  rtlReceipt: 'editorlm-cloud-rtl.json',
  idleReceipt: 'editorlm-cloud-idle.json',
});

// A short native input fence. It never extends a lease on replay and releases
// independently if the extension host or root guard disappears. The notice is
// outside extension HTML; no input payload is inspected or retained.
function installInputFence(scope, activity, showNotice = false) {
  let hold, timer, notice, composing = false;
  const time = () => scope.performance.now();
  function release(id) {
    if (!hold || hold.id !== id) return false;
    hold = undefined; scope.clearTimeout(timer); notice?.remove(); notice = undefined;
    activity(); return true;
  }
  function current() {
    if (hold && (!Number.isFinite(time()) || time() < hold.started || time() >= hold.expires)) release(hold.id);
    return hold ? { id: hold.id, remaining: Math.max(0, Math.floor(hold.expires - time())) } : undefined;
  }
  function acquire(id) {
    const existing = current();
    if (existing) return existing.id === id;
    if (composing) return false;
    const started = time();
    if (!Number.isFinite(started)) return false;
    if (showNotice) {
      const doc = scope.document;
      if (!doc?.body) return false;
      notice = doc.createElement('div');
      notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'assertive');
      notice.textContent = doc.documentElement.lang.startsWith('he')
        ? 'העריכות נשמרות לקראת ניתוק. אם הניתוק יבוטל, העריכה תתאפשר שוב בתוך כמה שניות.'
        : 'Saving before disconnection. If disconnection is cancelled, editing will resume in a few seconds.';
      notice.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(20,20,20,.92);color:white;font:16px sans-serif;text-align:center;cursor:wait;';
      doc.body.appendChild(notice);
    }
    hold = { id, started, expires: started + 15000 };
    timer = scope.setTimeout(() => release(id), 15000);
    timer?.unref?.();
    return true;
  }
  const input = event => {
    if (event.isTrusted !== true) return;
    const held = current();
    if (held) {
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
    } else {
      if (event.type === 'compositionstart') composing = true;
      if (event.type === 'compositionend' || event.type === 'blur') composing = false;
    }
    activity();
  };
  function listen(win) {
    for (const name of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'click', 'dblclick',
      'keydown', 'keyup', 'beforeinput', 'input', 'wheel', 'touchstart', 'touchmove', 'touchend',
      'compositionstart', 'compositionupdate', 'compositionend', 'paste', 'cut', 'drop', 'dragstart']) {
      win.removeEventListener?.(name, input, true);
      win.addEventListener(name, input, { capture: true, passive: false });
    }
  }
  return { acquire, release, current, listen, known: () => !composing };
}

// Serialized into the native workbench. No content, key names, paths, command
// arguments or chat state enters this metadata channel.
function installBrowser(scope, commands, createFence = installInputFence, watchStartup = observeWebviewStartup) {
  const identity = scope.crypto.randomUUID(), views = new Map();
  let last = scope.performance.now(), clock = last, sequence = 0, valid = true;
  const now = () => {
    const value = scope.performance.now();
    if (!Number.isFinite(value) || value < clock) valid = false;
    clock = value;
    return value;
  };
  const activity = () => { last = now(); sequence++; };
  const fence = createFence(scope, activity, true);
  fence.listen(scope);
  for (const name of ['focus', 'blur', 'pageshow'])
    scope.addEventListener(name, event => { if (event.isTrusted === true) activity(); }, true);
  const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
  const holdId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  function sendRelease(id) {
    for (const view of views.keys()) {
      try { Promise.resolve(view._send('editorlm-idle-release', { holdId: id })).catch(() => {}); }
      catch { /* Preload leases also expire independently. */ }
    }
  }
  function release(id) {
    const held = fence.current();
    if (held && held.id !== id) return false;
    fence.release(id); sendRelease(id);
    // Also invalidate an acquire command which arrives after its cancellation.
    activity(); return true;
  }
  function register(view) {
    if (views.has(view)) throw Error('cloud_idle_duplicate_webview');
    const state = { pending: new Map(), identity: undefined, sequence: -1, cancelStartup: undefined };
    views.set(view, state); activity();
    const subscription = view.on('editorlm-idle', message => {
      if (!message || typeof message !== 'object' || Array.isArray(message)
        || !uuid(message.identity) || !Number.isSafeInteger(message.sequence) || message.sequence < 0
        || Object.keys(message).sort().join() !== 'holdId,holdRemainingMs,identity,known,nonce,sequence'
        || typeof message.known !== 'boolean' || !uuid(message.nonce)
        || !(message.holdId === null || holdId(message.holdId))
        || !Number.isSafeInteger(message.holdRemainingMs) || message.holdRemainingMs < 0 || message.holdRemainingMs > 15000
        || message.holdId === null && message.holdRemainingMs !== 0) return;
      const resolve = state.pending.get(message.nonce);
      if (!resolve) return;
      state.pending.delete(message.nonce);
      if (state.identity !== message.identity || state.sequence !== message.sequence) activity();
      const ordered = state.identity !== message.identity || message.sequence >= state.sequence;
      state.identity = message.identity; state.sequence = message.sequence;
      resolve({ ...message, known: message.known && ordered });
    });
    return { dispose() {
      state.cancelStartup?.();
      subscription.dispose(); views.delete(view); activity();
      for (const resolve of state.pending.values()) resolve(undefined);
      state.pending.clear();
    } };
  }
  async function collect(request, acquiring = false) {
    const before = [...views.keys()], started = now(), held = fence.current();
    const expectedSequence = sequence;
    let known = valid && fence.known() && before.length <= 32;
    let remaining = held?.remaining ?? 0;
    if (known) {
      const results = await Promise.all(before.map(view => new Promise(resolve => {
        const state = views.get(view), nonce = scope.crypto.randomUUID();
        let settled = false;
        const done = value => {
          if (settled) return;
          settled = true; scope.clearTimeout(timer); state.pending.delete(nonce); resolve(value);
        };
        const timer = scope.setTimeout(() => done(undefined), 1200);
        state.pending.set(nonce, done);
        const data = acquiring ? { nonce, holdId: held.id, identity: state.identity, sequence: state.sequence } : { nonce };
        try { Promise.resolve(view._send(acquiring ? 'editorlm-idle-hold' : 'editorlm-idle-snapshot', data))
          .then(sent => { if (sent !== true) done(undefined); }, () => done(undefined)); }
        catch { done(undefined); }
      })));
      known = results.every(value => value?.known === true && value.holdId === (held?.id ?? null))
        && before.length === views.size && before.every(view => views.has(view));
      if (held && known) remaining = Math.min(remaining, ...results.map(value => value.holdRemainingMs));
    }
    const ended = now(), current = fence.current();
    known = known && valid && ended - started <= 1500 && (!held || current?.id === held.id);
    if (acquiring) known = known && sequence === expectedSequence;
    if (held) remaining = Math.max(0, Math.min(remaining - Math.ceil(ended - started), current?.remaining ?? 0));
    if (held && remaining <= 0) known = false;
    if (!known) activity();
    return { schemaVersion: 2, nonce: request.nonce, identity, sequence,
      idleForMs: Math.max(0, Math.floor(ended - last)), known,
      holdId: current?.id ?? null, holdRemainingMs: current ? remaining : 0 };
  }
  commands.registerCommand('_editorlm.cloudIdle.snapshot', async (_accessor, request) => {
    if (!request || Object.keys(request).join() !== 'nonce' || !uuid(request.nonce)) throw Error('cloud_idle_browser_request_invalid');
    return collect(request);
  });
  commands.registerCommand('_editorlm.cloudIdle.hold', async (_accessor, request) => {
    if (!request || Object.keys(request).sort().join() !== 'holdId,identity,nonce,sequence'
      || !uuid(request.nonce) || !uuid(request.identity) || !holdId(request.holdId)
      || !Number.isSafeInteger(request.sequence) || request.sequence < 0) throw Error('cloud_idle_browser_request_invalid');
    if (request.identity !== identity || request.sequence !== sequence || !valid || !fence.acquire(request.holdId))
      return { known: false };
    const result = await collect(request, true);
    if (!result.known) release(request.holdId);
    return result;
  });
  commands.registerCommand('_editorlm.cloudIdle.release', (_accessor, request) => {
    if (!request || Object.keys(request).join() !== 'holdId' || !holdId(request.holdId)) throw Error('cloud_idle_browser_request_invalid');
    return release(request.holdId);
  });
  commands.registerCommand('_editorlm.cloudIdle.disconnect', async (_accessor, request) => {
    if (!request || Object.keys(request).sort().join() !== 'accountOrigin,holdId,identity,nonce,sequence'
      || !uuid(request.nonce) || !uuid(request.identity) || !holdId(request.holdId)
      || !Number.isSafeInteger(request.sequence) || request.sequence < 0
      || typeof request.accountOrigin !== 'string') throw Error('cloud_idle_browser_request_invalid');
    const url = new URL(request.accountOrigin);
    if (request.accountOrigin !== 'https://' + url.hostname || url.hostname.length > 253
      || !url.hostname.endsWith('.editorlm.com')
      || url.hostname.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
      || ['app.editorlm.com', 'skills.editorlm.com', 'www.editorlm.com', 'cloud.editorlm.com',
        'test-cloud.editorlm.com', 'workspaces.editorlm.com', 'test-workspaces.editorlm.com'].includes(url.hostname)
      || url.hostname.endsWith('.workspaces.editorlm.com') || url.hostname.endsWith('.test-workspaces.editorlm.com'))
      throw Error('cloud_idle_browser_destination_invalid');
    const reply = requested => ({ schemaVersion: 1, nonce: request.nonce, identity,
      sequence, holdId: request.holdId, requested });
    if (request.identity !== identity || request.sequence !== sequence || fence.current()?.id !== request.holdId)
      return reply(false);
    const checked = await collect(request);
    if (!checked.known || request.sequence !== sequence || checked.holdId !== request.holdId
      || fence.current()?.id !== request.holdId) return reply(false);
    // Leave the normal browser unload/veto behavior intact. This is only a
    // request: root-side connection/process observation must confirm closure.
    // No await between the last input check and requesting native navigation.
    scope.location.replace(request.accountOrigin + '/account');
    return reply(true);
  });
  function starting(view) {
    const state = views.get(view);
    if (!state) throw Error('cloud_idle_unregistered_webview');
    state.cancelStartup?.();
    state.cancelStartup = watchStartup(scope, view, message => {
      // Use the pinned workbench's existing error route and notification.
      // Never synthesize a ready port or claim that the failed view is idle.
      for (const handler of view._messageHandlers.get('fatal-error') ?? []) handler({ message });
    });
  }
  return { register, starting };
}

// Inner worker/document deadlines cannot run until this outer document starts.
// A missing native ready handshake therefore needs a workbench-side deadline.
function observeWebviewStartup(scope, view, failed) {
  const element = view.element;
  let deadline, poll, settled = false;
  const cancel = () => {
    settled = true;
    scope.clearTimeout(deadline); scope.clearInterval(poll);
  };
  const finished = () => {
    if (view._disposed || view.element !== element || !element?.isConnected || view._messagePort) {
      cancel(); return true;
    }
    return false;
  };
  deadline = scope.setTimeout(() => {
    if (settled || finished()) return;
    cancel();
    failed('The editor interface did not finish loading. Reload the editor to try again.');
  }, 15000);
  poll = scope.setInterval(() => { if (!settled) finished(); }, 100);
  return cancel;
}

// Runs in the existing webview preload, outside extension-provided HTML.
// Nested frames whose input is not observed deliberately produce unknown.
function installPreload(scope, messaging, active, pending, createFence = installInputFence) {
  const identity = scope.crypto.randomUUID(), hooked = new WeakMap();
  let sequence = 0;
  const fence = createFence(scope, () => { sequence++; });
  function attach(win) {
    fence.listen(win); hooked.set(win.document, win); sequence++;
  }
  function ready() {
    try {
      const frame = active(), doc = frame?.contentDocument, win = frame?.contentWindow;
      return fence.known() && !pending() && !!doc && hooked.get(doc) === win && doc.readyState === 'complete'
        && doc.querySelectorAll('iframe,frame,object,embed').length === 0;
    } catch { return false; }
  }
  function reply(request, known) {
    const held = fence.current();
    messaging.postMessage('editorlm-idle', { nonce: request.nonce, identity, sequence, known,
      holdId: held?.id ?? null, holdRemainingMs: held?.remaining ?? 0 });
  }
  const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
  const holdId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  messaging.onMessage('editorlm-idle-snapshot', (_event, request) => {
    if (!request || Object.keys(request).join() !== 'nonce' || !uuid(request.nonce)) return;
    reply(request, ready());
  });
  messaging.onMessage('editorlm-idle-hold', (_event, request) => {
    if (!request || Object.keys(request).sort().join() !== 'holdId,identity,nonce,sequence'
      || !uuid(request.nonce) || !uuid(request.identity) || !holdId(request.holdId)
      || !Number.isSafeInteger(request.sequence) || request.sequence < 0) return;
    reply(request, request.identity === identity && request.sequence === sequence && ready() && fence.acquire(request.holdId));
  });
  messaging.onMessage('editorlm-idle-release', (_event, request) => {
    if (!request || Object.keys(request).join() !== 'holdId' || !holdId(request.holdId)) return;
    if (fence.current() && fence.current().id !== request.holdId) return;
    fence.release(request.holdId); sequence++; // Cancels a late acquire too.
  });
  return { attach };
}

function strip(text) { return text.replace(marker, ''); }
function insert(text, anchor, id, code) {
  if (text.split(anchor).length !== 2) throw Error('Unknown pinned idle ' + id + ' anchor; no files changed');
  return text.replace(anchor, '/*EDITORLM-IDLE-' + id + '*/' + code + '/*EDITORLM-IDLE-END*/' + anchor);
}
function patchWorkbench(text, preloadHash) {
  text = strip(text);
  if (preloadHash !== undefined) {
    if (typeof preloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(preloadHash)) throw Error('Invalid preload digest');
    text = insert(text, cacheAnchor, 'CACHE', 'r.editorlmIdle=' + JSON.stringify(preloadHash) + ';');
  }
  text = insert(text, commandAnchor, 'BROWSER', 'const editorlmIdleBrowser=(' + installBrowser.toString() + ')(globalThis,qe,' + installInputFence.toString() + ',' + observeWebviewStartup.toString() + ');');
  text = insert(text, startupAnchor, 'STARTUP', 'editorlmIdleBrowser.starting(this),');
  return insert(text, webviewAnchor, 'VIEW', 'this._register(editorlmIdleBrowser.register(this)),');
}
// Same-origin outer webviews only. Inner extension documents cannot request
// control of other clients. Adapted from code-server PR 8074 (MIT).
function installWorkerClaim(scope) {
  const root = scope.location.pathname.replace(/\/service-worker\.js$/, '');
  scope.addEventListener('message', event => {
    if (event.data?.channel !== 'editorlm-claim-webview' || event.source?.type !== 'window') return;
    try {
      const url = new URL(event.source.url);
      if (url.origin === scope.location.origin && [root + '/', root + '/index.html', root + '/index-no-csp.html'].includes(url.pathname))
        event.waitUntil(scope.clients.claim());
    } catch { /* A malformed or detached client cannot authorize a claim. */ }
  });
}

// A matching installed worker can serve a webview while Chrome queues an
// update. A root PWA worker or another scope/query is never sufficient.
async function ensureWebviewWorker(scope, swPath) {
  const workers = scope.navigator.serviceWorker;
  const expected = new URL(swPath, scope.location.href).href;
  const expectedScope = new URL('./', scope.location.href).href;
  const bounded = async (promise, ms, label) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = scope.setTimeout(() => reject(new Error('Webview service worker ' + label + ' timed out. Reload the editor to try again.')), ms);
      })]);
    } finally { scope.clearTimeout(timer); }
  };
  const matches = registration => registration?.scope === expectedScope
    && registration.active?.scriptURL === expected && registration.active.state === 'activated';
  const existing = await bounded(workers.getRegistration(scope.location.href), 2000, 'lookup');
  const reused = matches(existing);
  const registration = reused ? existing : await bounded(workers.register(swPath), 10000, 'registration');
  if (registration?.scope !== expectedScope) throw Error('Unexpected webview worker scope.');
  if (reused) {
    try { await bounded(registration.update(), 3000, 'update'); }
    catch {
      // Fallback requires a still-matching active registration and then the
      // exact controller below. An update failure grants no new authority.
      if (!matches(registration)) throw Error('Matching webview worker is no longer active. Reload the editor to try again.');
    }
  }
  if (workers.controller?.scriptURL === expected && workers.controller.state === 'activated') return;
  await new Promise((resolve, reject) => {
    let timer, interval;
    const cleanup = () => {
      scope.clearTimeout(timer); scope.clearInterval(interval);
      workers.removeEventListener('controllerchange', check);
    };
    const check = () => {
      if (workers.controller?.scriptURL === expected && workers.controller.state === 'activated') {
        cleanup(); resolve();
      } else if (matches(registration)) {
        try { registration.active.postMessage({ channel: 'editorlm-claim-webview' }); }
        catch { cleanup(); reject(new Error('Webview worker control is unavailable. Reload the editor to try again.')); }
      }
    };
    timer = scope.setTimeout(() => { cleanup(); reject(new Error('Timed out waiting for the matching webview service worker. Reload the editor to try again.')); }, 10000);
    interval = scope.setInterval(check, 250);
    workers.addEventListener('controllerchange', check);
    check();
  });
}

function patchWorker(text) {
  text = strip(text).trimEnd();
  const anchor = 'switch(t.data.channel){';
  if (text.split(anchor).length !== 2 || !text.includes('sw.clients.claim()') || !text.includes('sw.skipWaiting()'))
    throw Error('Unknown pinned webview worker');
  text = text.replace(anchor, anchor + '/*EDITORLM-IDLE-CLAIMCASE*/case"editorlm-claim-webview":return;/*EDITORLM-IDLE-END*/');
  const fetchAnchor = 'const r=new URL(t.request.url);if(typeof resourceBaseAuthority';
  if (text.split(fetchAnchor).length !== 2) throw Error('Unknown pinned webview fetch handler');
  text = text.replace(fetchAnchor, 'const r=new URL(t.request.url);/*EDITORLM-IDLE-FETCH*/if(editorlmBootstrapFetch(sw,t))return;/*EDITORLM-IDLE-END*/if(typeof resourceBaseAuthority');
  return text + '\n/*EDITORLM-IDLE-BOOTSTRAPFETCH*/const editorlmBootstrapFetch=' + forwardWebviewBootstrap.toString() + ';/*EDITORLM-IDLE-END*/'
    + '\n/*EDITORLM-IDLE-CLAIM*/(' + installWorkerClaim.toString() + ')(self);/*EDITORLM-IDLE-END*/';
}

// Explicitly finish the same-origin bootstrap navigation. On a newly activated
// worker, Chromium can leave this iframe on about:blank when the fetch handler
// falls through. Keep the original Request (credentials, headers and cache);
// all extension resources and other navigations retain the native routing.
function forwardWebviewBootstrap(scope, event) {
  const url = new URL(event.request.url);
  const root = scope.location.pathname.replace(/\/service-worker\.js$/, '');
  if (event.request.method !== 'GET' || url.origin !== scope.location.origin
    || url.pathname !== root + '/fake.html') return false;
  event.respondWith(scope.fetch(event.request));
  return true;
}

function patchWorkerBootstrap(script) {
  const start = 'const workerReady = new Promise((resolve, reject) => {';
  const end = '\n\t\t/**\n\t\t *  @type {import(\'../webviewMessages\').WebviewHostMessaging}';
  const patched = /\/\*EDITORLM-WORKER-BOOTSTRAP\*\/[\s\S]*?\/\*EDITORLM-WORKER-END\*\//g;
  if (script.includes('/*EDITORLM-WORKER-BOOTSTRAP*/')) {
    const found = script.match(patched);
    if (found?.length !== 1) throw Error('Unknown patched worker bootstrap');
    return script.replace(patched, workerBootstrap());
  }
  const at = script.indexOf(start), until = script.indexOf(end, at);
  if (at < 0 || until < 0 || script.split(start).length !== 2 || script.split(end).length !== 2)
    throw Error('Unknown pinned worker bootstrap');
  const prior = script.slice(at, until);
  if (!prior.includes('navigator.serviceWorker.register(swPath)') || !prior.includes('await registration.update()'))
    throw Error('Unknown pinned worker update contract');
  return script.slice(0, at) + workerBootstrap() + script.slice(until);
}

function workerBootstrap() {
  return '/*EDITORLM-WORKER-BOOTSTRAP*/const workerReady = (async () => {\n'
    + 'if (disableServiceWorker) return;\n'
    + 'if (!areServiceWorkersEnabled()) throw new Error("Service Workers are not enabled. Webviews will not work.");\n'
    + 'const swPath = encodeURI(`service-worker.js?v=${expectedWorkerVersion}&vscode-resource-base-authority=${searchParams.get("vscode-resource-base-authority")}&remoteAuthority=${searchParams.get("remoteAuthority") ?? ""}&platform=${searchParams.get("platform")}&editorlm-webview=2`);\n'
    + 'try { await (' + ensureWebviewWorker.toString() + ')(globalThis, swPath); } catch (error) {\n'
    + 'if (!onElectron && error instanceof Error && error.message.includes("user denied permission")) throw new Error(`Could not register service worker. Please make sure third party cookies are enabled: ${error}`);\n'
    + 'throw new Error(`Could not register service worker: ${error}.`); }\n'
    + '})();\n/*EDITORLM-WORKER-END*/';
}

// A navigation can replace the initial about:blank Window and lose listeners
// attached to it. Observe the iframe element and verify the exact bootstrap
// document instead; never write extension HTML into a foreign/unknown document.
function awaitWebviewFrame(scope, frame, current, loaded, failed) {
  const expected = new URL(frame.src, scope.location.href).href;
  let timer, interval, settled = false;
  const cleanup = () => {
    settled = true;
    scope.clearTimeout(timer); scope.clearInterval(interval);
    frame.removeEventListener('load', check);
  };
  const check = () => {
    if (settled) return;
    if (!frame.parentElement || current() !== frame) { cleanup(); return; }
    let doc;
    try {
      doc = frame.contentDocument;
      if (!doc || doc.location.href !== expected || doc.readyState === 'loading') return;
    } catch { return; /* Unreadable navigation remains unknown until the deadline. */ }
    cleanup();
    try { loaded(doc); } catch (error) { failed(error); }
  };
  timer = scope.setTimeout(() => {
    if (settled) return;
    const active = !!frame.parentElement && current() === frame;
    cleanup();
    if (active) failed(new Error('The webview document did not finish loading. Reload the editor to try again.'));
  }, 10000);
  interval = scope.setInterval(check, 50);
  frame.addEventListener('load', check);
  check();
  return cleanup;
}

function patchFrameBootstrap(script) {
  const marker = /\/\*EDITORLM-FRAME-BOOTSTRAP\*\/[\s\S]*?\/\*EDITORLM-FRAME-END\*\//g;
  const replacement = '/*EDITORLM-FRAME-BOOTSTRAP*/(' + awaitWebviewFrame.toString()
    + ')(globalThis,newFrame,getPendingFrame,onFrameLoaded,error=>hostMessaging.postMessage("fatal-error",{message:String(error)}));/*EDITORLM-FRAME-END*/';
  if (script.includes('/*EDITORLM-FRAME-BOOTSTRAP*/')) {
    if (script.match(marker)?.length !== 1) throw Error('Unknown patched webview frame bootstrap');
    return script.replace(marker, replacement);
  }
  const start = 'if (!options.allowScripts && isSafari) {';
  const end = '\n\t\t\t\t/**\n\t\t\t\t * @param {Document} contentDocument\n\t\t\t\t * @param {Window} contentWindow';
  const at = script.indexOf(start), until = script.indexOf(end, at);
  if (at < 0 || until < 0 || script.split(start).length !== 2 || script.split(end).length !== 2
    || !script.slice(at, until).includes("addEventListener('DOMContentLoaded'"))
    throw Error('Unknown pinned webview frame bootstrap');
  return script.slice(0, at) + replacement + script.slice(until);
}

function patchPreload(text) {
  // The inline script's existing CSP hash must match before changing anything.
  const scripts = [...text.matchAll(/<script async type="module">([\s\S]*?)<\/script>/g)];
  if (scripts.length !== 1) throw Error('Unknown pinned webview script');
  const hash = value => crypto.createHash('sha256').update(value.replace(/\r\n?/g, '\n')).digest('base64');
  const original = scripts[0][1], priorHash = "'sha256-" + hash(original) + "'";
  if (text.split(priorHash).length !== 2) throw Error('Webview script CSP mismatch');
  let patched = patchFrameBootstrap(patchWorkerBootstrap(strip(original)));
  patched = insert(patched, declarationAnchor, 'DECLARATION', 'let editorlmIdlePreload;');
  patched = insert(patched, preloadAnchor, 'PRELOAD', 'editorlmIdlePreload=(' + installPreload.toString()
    + ')(globalThis,hostMessaging,getActiveFrame,getPendingFrame,' + installInputFence.toString() + ');');
  // The closure is initialized before signalReady allows the host to send HTML.
  patched = insert(patched, frameAnchor, 'FRAME', 'editorlmIdlePreload.attach(contentWindow);');
  return text.replace(original, patched).replace(priorHash, "'sha256-" + hash(patched) + "'");
}

/** Prepare the whole browser pair in memory for the existing image builder.
 * Never edits the tested distribution, installs files or starts services. */
function prepareAssets(appRoot, { workbenchPatch, receiptPatch } = {}) {
  const fs = require('node:fs'), path = require('node:path'), child = require('node:child_process');
  const root = fs.realpathSync(appRoot), sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const read = (relative, limit = 32 * 1024 * 1024) => {
    let current = root;
    for (const part of relative.split('/')) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) throw Error('Browser asset symlink rejected');
    }
    const info = fs.statSync(current);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw Error('Invalid browser asset');
    return fs.readFileSync(current, 'utf8');
  };
  const product = JSON.parse(read('product.json', 256 * 1024));
  if (!['ccc19adc2e8992e18b14dd25eb1e646f5b9ef7cf', '8b41915d25547e2edd553bab03ea4cbd621f98c5'].includes(product.commit)
    || product.checksums) throw Error('Unknown browser distribution');
  const original = Object.fromEntries(Object.entries(assetPaths).filter(([name]) => name !== 'idleReceipt')
    .map(([, relative]) => [relative, read(relative)]));
  const rtl = JSON.parse(original[assetPaths.rtlReceipt]);
  for (const [name, relative] of [['workbench.js', assetPaths.workbench], ['workbench.html', assetPaths.shell]])
    if (rtl.files?.[name]?.patched !== sha(original[relative])) throw Error('Browser changed outside verified patch');
  if (fs.existsSync(path.join(root, assetPaths.idleReceipt))) {
    const prior = JSON.parse(read(assetPaths.idleReceipt, 32 * 1024));
    // Verify every previously receipted byte before replacing static software.
    // The worker was covered by the image inventory before joining this pair;
    // inputs() checks that inventory on installed images, and image builds use
    // the pinned distribution. No profile or project record is rewritten.
    const names = Object.keys(original).sort(), priorNames = Object.keys(prior.files ?? {}).sort();
    const previousPair = names.filter(name => name !== assetPaths.worker);
    if (prior.schemaVersion !== 1 || prior.patchVersion !== 1 || prior.nativeCommit !== product.commit
      || !prior.files || ![names.join(), previousPair.join()].includes(priorNames.join())
      || priorNames.some(name => prior.files[name] !== sha(original[name]))) throw Error('Idle browser receipt mismatch');
  }
  const files = { ...original };
  files[assetPaths.preload] = patchPreload(original[assetPaths.preload]);
  files[assetPaths.worker] = patchWorker(original[assetPaths.worker]);
  const preloadHash = sha(files[assetPaths.preload]);
  const workbench = workbenchPatch ? workbenchPatch(original[assetPaths.workbench]) : original[assetPaths.workbench];
  files[assetPaths.workbench] = patchWorkbench(workbench, preloadHash);
  const oldUrl = 'workbench.js?editorlmRtl=' + sha(original[assetPaths.workbench]);
  if (original[assetPaths.shell].split(oldUrl).length !== 2) throw Error('Unknown workbench cache URL');
  files[assetPaths.shell] = original[assetPaths.shell].replace(oldUrl, 'workbench.js?editorlmRtl=' + sha(files[assetPaths.workbench]));
  for (const [name, relative] of [['workbench.js', assetPaths.workbench], ['workbench.html', assetPaths.shell]])
    rtl.files[name].patched = sha(files[relative]);
  if (receiptPatch) receiptPatch(rtl);
  files[assetPaths.rtlReceipt] = JSON.stringify(rtl, null, 2);
  for (const script of [files[assetPaths.workbench], files[assetPaths.worker], files[assetPaths.preload].match(/<script async type="module">([\s\S]*?)<\/script>/)[1]]) {
    const result = child.spawnSync(process.execPath, ['--check', '--input-type=module'], { input: script, encoding: 'utf8', timeout: 15_000 });
    if (result.status !== 0) throw Error('Prepared browser syntax invalid');
  }
  files[assetPaths.idleReceipt] = JSON.stringify({ schemaVersion: 1, patchVersion: 1, nativeCommit: product.commit,
    files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, sha(value)])) }, null, 2);
  return files;
}
module.exports = { installInputFence, installBrowser, installPreload, observeWebviewStartup, strip, patchWorkbench, patchPreload,
  ensureWebviewWorker, installWorkerClaim, patchWorker, patchWorkerBootstrap, awaitWebviewFrame, patchFrameBootstrap, forwardWebviewBootstrap,
  commandAnchor, webviewAnchor, preloadAnchor, declarationAnchor, frameAnchor, cacheAnchor, startupAnchor, assetPaths, prepareAssets };
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--prepare-assets') throw Error('Expected --prepare-assets <tested-app-root>');
  // Compose the existing native UI preparer first. The installed folder patch
  // must be an exact no-op on the resulting image, including its receipt.
  process.stdout.write(JSON.stringify(prepareAssets(process.argv[3], {
    workbenchPatch: require('./cloud-folder-picker.cjs').patch,
    receiptPatch: receipt => { receipt.folderPickerRoot = '/srv/editorlm/user/Documents'; receipt.documentsTrust = 'native-user-approval'; },
  })));
}
