'use strict';

const crypto = require('node:crypto');
const { createReader: createFundingReader } = require('./cloud-funding-admission.cjs');
const originalHash = 'bc0b44429768ea49c559c6a5524dcd710c500d6193f3bfe62c81cab75c18661c';
const currentHash = 'aa08689ac78ced0ea47ed11a6af67a62a9997963991a1cfaa65ea1fabaca726d';

// Entirely metadata-based. No prompts, results, item bodies, paths or tokens
// are retained. Unknown protocol paths cannot accidentally grant idle.
function createObserver() {
  const requests = new Map(), approvals = new Set(), threads = new Map();
  let unknown = false, sequence = 0;
  const require = value => { if (!value) throw Error('codex_idle_metadata_invalid'); };
  const id = value => {
    require(typeof value === 'string' && value.length > 0 && value.length <= 256);
    return value;
  };
  const requestId = value => {
    require(typeof value === 'string' || Number.isSafeInteger(value));
    return typeof value + ':' + id(String(value));
  };
  const thread = value => {
    const key = id(value);
    if (!threads.has(key)) {
      require(threads.size < 4096);
      threads.set(key, { status: 'unknown', observed: 0, turns: new Set(), finished: new Set(), awaiting: false });
    }
    return threads.get(key);
  };
  const status = (record, value) => {
    require(value && ['idle', 'active', 'notLoaded', 'systemError'].includes(value.type));
    record.status = value.type; record.observed = sequence;
  };
  const turn = (record, value, terminalOnly = false) => {
    require(value && ['inProgress', 'completed', 'failed', 'interrupted'].includes(value.status));
    const key = id(value.id);
    if (value.status === 'inProgress') {
      require(!terminalOnly);
      // A terminal notification may precede the original start RPC response.
      if (!record.finished.has(key)) record.turns.add(key);
    } else {
      record.turns.delete(key); require(record.finished.size < 4096); record.finished.add(key);
    }
    require(record.turns.size <= 256); record.awaiting = false;
  };
  const readOnly = new Set(['initialize', 'config/read', 'configRequirements/read', 'model/list', 'permissionProfile/list',
    'thread/list', 'thread/read', 'thread/queue/list', 'thread/turns/list', 'thread/items/list',
    'account/read', 'account/rateLimits/read', 'app/list', 'skills/list', 'mcpServerStatus/list', 'experimentalFeature/list']);
  const threadRequests = new Set(['thread/start', 'thread/resume', 'thread/fork']);
  const ignored = new Set(['account/updated', 'account/rateLimits/updated', 'app/list/updated',
    'thread/name/updated', 'thread/tokenUsage/updated', 'thread/settings/updated',
    'thread/attachment/updated', 'thread/project/updated', 'thread/prediction/updated',
    'turn/diff/updated', 'turn/plan/updated', 'model/rerouted', 'deprecationNotice', 'configWarning']);
  const guard = fn => value => {
    sequence++;
    try { require(Number.isSafeInteger(sequence)); fn(value); } catch { unknown = true; }
  };
  return {
    reset() { requests.clear(); approvals.clear(); threads.clear(); unknown = false; sequence = 0; },
    fail() { unknown = true; },
    outgoing: guard(message => {
      require(message && typeof message === 'object');
      if (typeof message.method !== 'string') {
        // An answer is not proof that the server consumed an approval. Only
        // serverRequest/resolved removes that pending server request.
        require(('result' in message || 'error' in message) && approvals.has(requestId(message.id)));
        return;
      }
      if (!('id' in message)) { require(message.method === 'initialized'); return; }
      const key = requestId(message.id), method = message.method;
      require(!requests.has(key) && requests.size < 4096);
      const value = { method, at: sequence, threadId: null };
      if (method === 'turn/start' || method === 'turn/interrupt' || method === 'thread/stop') {
        value.threadId = id(message.params?.threadId);
        const record = thread(value.threadId);
        if (method === 'turn/start') record.awaiting = true;
      } else require(readOnly.has(method) || threadRequests.has(method));
      requests.set(key, value);
    }),
    incoming: guard(message => {
      require(message && typeof message === 'object');
      if ('id' in message && ('result' in message || 'error' in message)) {
        const key = requestId(message.id), request = requests.get(key);
        require(request); requests.delete(key);
        if ('error' in message) {
          // A work-start error is not a reliable assertion that no turn began.
          if (request.method === 'initialize' || request.method === 'turn/start' || threadRequests.has(request.method)) unknown = true;
          return;
        }
        if (request.method === 'turn/start') turn(thread(request.threadId), message.result?.turn);
        else if (threadRequests.has(request.method)) {
          const result = message.result?.thread, record = thread(result?.id);
          // Do not replace a newer active notification with a stale RPC value.
          if (record.observed <= request.at) status(record, result.status);
        }
        return;
      }
      const method = message.method;
      require(typeof method === 'string');
      if ('id' in message) {
        const key = requestId(message.id);
        require(approvals.size < 4096 && !approvals.has(key)); approvals.add(key); return;
      }
      const params = message.params;
      if (method === 'remoteControl/status/changed') {
        // The pinned server emits this even before a first login or chat.
        // Only its explicit disabled/unattached state is harmless metadata.
        // Do not read or retain machine names or remote installation IDs;
        // enabled, attached or unfamiliar states remain unverified work.
        require(params && typeof params === 'object' && !Array.isArray(params)
          && params.status === 'disabled' && params.environmentId === null);
        return;
      }
      if (method === 'serverRequest/resolved') { require(params); approvals.delete(requestId(params.requestId)); return; }
      if (method === 'thread/started') { status(thread(params?.thread?.id), params.thread.status); return; }
      if (method === 'thread/status/changed') { status(thread(params?.threadId), params.status); return; }
      if (method === 'turn/started' || method === 'turn/completed') {
        const record = thread(params?.threadId);
        turn(record, params.turn, method === 'turn/completed'); return;
      }
      if (method.startsWith('item/') || method === 'error') {
        const record = thread(params?.threadId), key = id(params?.turnId);
        if (!record.finished.has(key)) record.turns.add(key);
        require(record.turns.size <= 256); return;
      }
      require(ignored.has(method));
    }),
    state() {
      if (unknown) return 'unknown';
      if (requests.size || approvals.size) return 'busy';
      for (const record of threads.values()) {
        if (record.status === 'unknown' || record.status === 'systemError') return 'unknown';
        if (record.status === 'active' || record.awaiting || record.turns.size) return 'busy';
      }
      return 'idle';
    },
  };
}

// Installed before startCodexProcess. Observes the existing transport; it does
// not issue requests, activate an agent, change process lifecycle or grant a
// root freeze exemption. Synchronous native methods retain their return types;
// every transport or lifecycle event vetoes an outstanding root handshake.
function install(vscode, context, manager, createObserver, createFundingReader) {
  const observer = createObserver(), restorations = [];
  const funding = createFundingReader();
  const maintenance = new Set(['config/read', 'configRequirements/read', 'model/list', 'permissionProfile/list',
    'thread/list', 'thread/read', 'thread/queue/list', 'thread/turns/list', 'thread/items/list',
    'account/read', 'account/rateLimits/read', 'app/list', 'skills/list', 'mcpServerStatus/list', 'experimentalFeature/list',
    'turn/interrupt', 'thread/stop', 'process/terminate']);
  const retired = new Set();
  let disposed = false, held = null;
  const now = () => Number(process.hrtime.bigint() / 1000000n);
  const openFence = id => {
    const fs = require('node:fs'), path = '/run/editorlm-idle-fences/' + id + '-' + process.pid + '-codex.fifo';
    for (const parent of ['/run', '/run/editorlm-idle-fences']) {
      const info = fs.lstatSync(parent);
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || info.mode & 0o022) throw Error('codex_idle_fence_invalid');
    }
    const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const info = fs.fstatSync(fd), named = fs.lstatSync(path);
      if (!info.isFIFO() || info.uid !== 0 || info.gid !== process.getgid() || (info.mode & 0o777) !== 0o620
        || info.nlink !== 1 || !named.isFIFO() || named.dev !== info.dev || named.ino !== info.ino) throw Error('codex_idle_fence_invalid');
    } catch (error) { fs.closeSync(fd); throw error; }
    let closed = false;
    return { get healthy() { return !closed; },
      veto() {
        if (closed) return;
        try { if (fs.writeSync(fd, new Uint8Array([1])) !== 1) throw Error('short_fence_write'); }
        catch (error) {
          // EAGAIN already means a full pipe of vetoes. Other failures close
          // this provider's writer so no other provider can mask its EOF.
          if (error?.code !== 'EAGAIN' && error?.code !== 'EWOULDBLOCK') this.close();
        }
      },
      close() { if (!closed) { closed = true; try { fs.closeSync(fd); } catch {} } },
    };
  };
  const veto = () => { if (held) { held.invalidated = true; held.fence.veto(); } };
  const release = id => {
    if (!held || held.id !== id) return;
    const previous = held; held = null;
    previous.fence.close(); clearTimeout(previous.timer);
    if (retired.size < 4096) retired.add(id);
  };
  const current = () => { if (held && now() >= held.expires) release(held.id); return held; };
  const wrap = (name, before, after) => {
    const original = manager[name], own = Object.hasOwn(manager, name);
    if (typeof original !== 'function') throw Error('codex_idle_contract_invalid');
    const wrapped = function (...args) {
      veto();
      before(...args);
      try { const value = original.apply(this, args); after?.(value); return value; }
      catch (error) { observer.fail(); throw error; }
    };
    manager[name] = wrapped; restorations.push({ name, original, own, wrapped });
  };
  const hooks = { editorlmIdleObserve: value => { veto(); observer.incoming(value); },
    editorlmIdleOutgoing: value => { veto(); observer.outgoing(value); },
    editorlmFundingAdmit: method => {
      veto();
      if (maintenance.has(method)) return true;
      try { return ['funded', 'grace'].includes(funding().state); }
      catch { return false; }
    },
    editorlmIdleUnknown: () => { veto(); observer.fail(); },
    editorlmIdleReset: () => { veto(); observer.reset(); } };
  for (const [name, hook] of Object.entries(hooks)) {
    if (name in manager) throw Error('codex_idle_contract_invalid');
    manager[name] = hook;
  }
  wrap('startCodexProcess', () => observer.fail(), value => { if (value?.success !== true) observer.fail(); });
  wrap('sendMessage', observer.outgoing, value => { if (value !== true) observer.fail(); });
  wrap('broadcastFatalError', () => observer.fail());
  wrap('teardownProcess', () => observer.fail());
  const snapshot = request => {
    const nonce = request && typeof request.nonce === 'string' && /^[a-f0-9-]{36}$/.test(request.nonce) ? request.nonce : null;
    const result = (state, processes = []) => ({ schemaVersion: 1, nonce, state, processes });
    if (!nonce || process.platform !== 'linux' || disposed) return result('unknown');
    current();
    if (held && !held.fence.healthy) return result('unknown');
    if (held?.invalidated) return result('busy');
    try {
      if (restorations.some(value => manager[value.name] !== value.wrapped)
        || Object.entries(hooks).some(([name, hook]) => manager[name] !== hook) || manager.initialized !== true
        || manager.fatalError !== null || manager.processExit !== null || manager.stdoutReaderFinished !== false) return result('unknown');
      const state = observer.state(); if (state !== 'idle') return result(state);
      const proc = manager.proc, reader = manager.stdoutMessageReader;
      if (!proc || !Number.isSafeInteger(proc.pid) || proc.pid <= 1 || proc.pid > 2147483647
        || proc.killed !== false || proc.exitCode !== null || !reader) return result('unknown');
      if (proc.stdin?.destroyed !== false || proc.stdout?.destroyed !== false
        || !Number.isSafeInteger(proc.stdout.readableLength) || proc.stdout.readableLength < 0) return result('unknown');
      if (proc.stdout.readableLength || reader.getCurrentLineProgress() !== null
        || manager.incomingLineProcessor.getQueueDepth() !== 0) return result('busy');
      for (const name of ['pendingRequests', 'pendingTurnStartRequestIds', 'pendingPrewarmedThreadStartRequestIds']) {
        const value = manager[name];
        if (!(value instanceof Map || value instanceof Set)) return result('unknown');
        if (value.size) return result('busy');
      }
      if (!Array.isArray(manager.pendingNotifications)) return result('unknown');
      if (manager.pendingNotifications.length) return result('busy');
      const stat = require('node:fs').readFileSync('/proc/' + proc.pid + '/stat', 'utf8');
      if (stat.length > 8192 || !stat.startsWith(proc.pid + ' (')) return result('unknown');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/), start = fields[19];
      if (!['R', 'S'].includes(fields[0]) || !/^[0-9]{1,32}$/.test(start ?? '')) return result('unknown');
      return result('idle', [{ pid: proc.pid, start }]);
    } catch { return result('unknown'); }
  };
  context.subscriptions.push(vscode.commands.registerCommand('_editorlm.cloudIdle.codex', snapshot));
  context.subscriptions.push(vscode.commands.registerCommand('_editorlm.cloudIdle.codexHold', request => {
    if (!request || Object.keys(request).sort().join() !== 'action,holdId,nonce'
      || !['prepare', 'status', 'cancel'].includes(request.action)
      || typeof request.holdId !== 'string' || !/^[a-f0-9]{64}$/.test(request.holdId)
      || typeof request.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(request.nonce)) throw Error('codex_idle_request_invalid');
    if (request.action === 'cancel') {
      if (retired.size < 4096) retired.add(request.holdId);
      release(request.holdId);
    }
    const observed = snapshot(request);
    if (request.action === 'prepare' && !current() && observed.state === 'idle'
      && !retired.has(request.holdId) && retired.size < 4096) {
      const id = request.holdId;
      try {
        const fence = openFence(id);
        held = { id, fence, expires: now() + 15000, timer: setTimeout(() => release(id), 15000) };
        held.timer.unref?.();
      } catch { observed.state = 'unknown'; }
    }
    const lease = current();
    return { schemaVersion: 1, nonce: request.nonce, state: observed.state,
      processes: observed.state === 'idle' ? observed.processes : [],
      holdId: lease?.id ?? null, remainingMs: lease ? Math.max(0, lease.expires - now()) : 0,
      fenceReady: !!lease?.fence.healthy };
  }));
  context.subscriptions.push({ dispose() {
    disposed = true;
    if (held) release(held.id);
    for (const value of restorations) if (manager[value.name] === value.wrapped) {
      if (value.own) manager[value.name] = value.original; else delete manager[value.name];
    }
    for (const [name, hook] of Object.entries(hooks)) if (manager[name] === hook) delete manager[name];
  } });
}

const changes = [
  ['let y=new rF(t.extensionUri,u);e.push(y);', `let y=new rF(t.extensionUri,u);(${install.toString()})(Mt,t,y,${createObserver.toString()},${createFundingReader.toString()});e.push(y);`],
  ['sendProviderRequest(e,r,n,o,i,s){let a=',
    'sendProviderRequest(e,r,n,o,i,s){if(this.editorlmFundingAdmit?.(n)!==!0){this.providers.get(e)?.onResult?.({id:r,error:{code:-32000,message:"This workspace cannot start new work. Check your EditorLM account.",data:{code:"editorlm_funding_required"}}});return}let a='],
  ['return this.routeIncomingMessage(ff(e),r);if(this.isMcpResponseMessage(e))',
    'return this.routeIncomingMessage(ff(e),r);this.editorlmIdleObserve?.(e);if(this.isMcpResponseMessage(e))'],
  ['for(let r of e){let n=ff(r);for(let s of this.internalNotificationHandlers)',
    'for(let r of e){let n=ff(r);this.editorlmIdleObserve?.(n);for(let s of this.internalNotificationHandlers)'],
  ['onError:(r,n)=>{this.logger.error("Failed to parse app-server stdout JSONL message",',
    'onError:(r,n)=>{this.editorlmIdleUnknown?.();this.logger.error("Failed to parse app-server stdout JSONL message",'],
  ['this.proc=e,this.initialized=!1,this.lastOutboundMethod=null,',
    'this.proc=e,this.editorlmIdleReset?.(),this.initialized=!1,this.lastOutboundMethod=null,'],
  ['this.recordLastOutboundMethod(r.method),e.stdin.destroyed?',
    'this.editorlmIdleOutgoing?.(r),this.recordLastOutboundMethod(r.method),e.stdin.destroyed?'],
  ['&&e.id===B6e){if("error"in e&&e.error)',
    '&&e.id===B6e){this.editorlmIdleObserve?.(e);if("error"in e&&e.error)'],
];
const currentChanges = [
  ['let m=new bq(e.extensionUri,i);t.push(m);', `let m=new bq(e.extensionUri,i);(${install.toString()})(Rr,e,m,${createObserver.toString()},${createFundingReader.toString()});t.push(m);`],
  ['sendProviderRequest(t,r,n,o,i,s){let a=',
    'sendProviderRequest(t,r,n,o,i,s){if(this.editorlmFundingAdmit?.(n)!==!0){this.providers.get(t)?.onResult?.({id:r,error:{code:-32000,message:"This workspace cannot start new work. Check your EditorLM account.",data:{code:"editorlm_funding_required"}}});return}let a='],
  ['return this.routeIncomingMessage(ng(t),r);if(this.isMcpResponseMessage(t))',
    'return this.routeIncomingMessage(ng(t),r);this.editorlmIdleObserve?.(t);if(this.isMcpResponseMessage(t))'],
  ['for(let r of t){let n=ng(r);for(let s of this.internalNotificationHandlers)',
    'for(let r of t){let n=ng(r);this.editorlmIdleObserve?.(n);for(let s of this.internalNotificationHandlers)'],
  ['onError:(o,i)=>{this.logger.error("Failed to parse app-server stdout JSONL message",',
    'onError:(o,i)=>{this.editorlmIdleUnknown?.();this.logger.error("Failed to parse app-server stdout JSONL message",'],
  ['this.proc=t,this.initialized=!1,this.lastOutboundMethod=null,',
    'this.proc=t,this.editorlmIdleReset?.(),this.initialized=!1,this.lastOutboundMethod=null,'],
  ['this.recordLastOutboundMethod(o.method),t.stdin.destroyed?',
    'this.editorlmIdleOutgoing?.(o),this.recordLastOutboundMethod(o.method),t.stdin.destroyed?'],
  ['&&t.id===g9e){if("error"in t&&t.error)',
    '&&t.id===g9e){this.editorlmIdleObserve?.(t);if("error"in t&&t.error)'],
];
const wrapped = (after, index) => `/*EDITORLM-CODEX-ACTIVITY-${index}*/${after}/*EDITORLM-CODEX-ACTIVITY-${index}-END*/`;
function strip(text) {
  for (const selected of [changes, currentChanges])
    for (const [index, [before, after]] of selected.entries()) text = text.replaceAll(wrapped(after, index), before);
  return text;
}
function patch(text) {
  const input = strip(text);
  const digest = crypto.createHash('sha256').update(input).digest('hex');
  const selected = digest === originalHash ? changes : digest === currentHash ? currentChanges : null;
  if (!selected || selected.some(([before]) => input.split(before).length !== 2))
    throw Error('Unknown pinned Codex activity bundle; no files changed');
  let output = input;
  for (const [index, [before, after]] of selected.entries()) output = output.replace(before, wrapped(after, index));
  return output;
}
module.exports = { createObserver, install, patch, strip, originalHash, currentHash };
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--prepare-asset') throw Error('Expected --prepare-asset FILE');
  const fs = require('node:fs'), file = process.argv[3], info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw Error('Invalid Codex asset');
  process.stdout.write(patch(fs.readFileSync(file, 'utf8')));
}
