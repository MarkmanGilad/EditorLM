'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const adapter = require('../infrastructure/azure/cloud-codex-activity.cjs');
const nonce = '00000000-0000-4000-8000-000000000000';
const notify = (observer, method, params) => observer.incoming({ method, params });
const status = (observer, type) => notify(observer, 'thread/status/changed', { threadId: 'thread-a', status: { type } });
const turn = (observer, method, state = 'inProgress', id = 'turn-a') => notify(observer, method,
  { threadId: 'thread-a', turn: { id, status: state } });

test('turn response, terminal turn and thread idle are separate evidence', () => {
  for (const final of ['completed', 'failed', 'interrupted']) {
    const o = adapter.createObserver(); status(o, 'idle');
    o.outgoing({ id: 'provider:start', method: 'turn/start', params: { threadId: 'thread-a' } });
    assert.equal(o.state(), 'busy');
    o.incoming({ id: 'provider:start', result: { turn: { id: 'turn-a', status: 'inProgress' } } });
    status(o, 'active'); status(o, 'idle');
    assert.equal(o.state(), 'busy', 'Idle notification cannot erase an unfinished turn');
    status(o, 'active'); turn(o, 'turn/completed', final);
    assert.equal(o.state(), 'busy', 'Completion cannot erase active thread state');
    status(o, 'idle'); assert.equal(o.state(), 'idle');
  }
});

test('completed notification preceding the start response does not resurrect work', () => {
  const o = adapter.createObserver(); status(o, 'idle');
  o.outgoing({ id: 1, method: 'turn/start', params: { threadId: 'thread-a' } });
  turn(o, 'turn/started'); turn(o, 'turn/completed', 'completed'); status(o, 'idle');
  assert.equal(o.state(), 'busy');
  o.incoming({ id: 1, result: { turn: { id: 'turn-a', status: 'inProgress' } } });
  assert.equal(o.state(), 'idle');
  turn(o, 'turn/started', 'inProgress', 'turn-b'); assert.equal(o.state(), 'busy');
  turn(o, 'turn/completed', 'failed', 'turn-a'); assert.equal(o.state(), 'busy');
});

test('a stale resume response cannot overwrite newer active status', () => {
  const o = adapter.createObserver();
  o.outgoing({ id: 'resume', method: 'thread/resume', params: { threadId: 'thread-a' } });
  status(o, 'active');
  o.incoming({ id: 'resume', result: { thread: { id: 'thread-a', status: { type: 'idle' } } } });
  assert.equal(o.state(), 'busy'); status(o, 'idle'); assert.equal(o.state(), 'idle');
});

test('all requests are tracked even when the native optional delivery map is empty', () => {
  const o = adapter.createObserver();
  o.outgoing({ id: 7, method: 'model/list', params: {} });
  o.outgoing({ id: '7', method: 'config/read', params: {} });
  assert.equal(o.state(), 'busy');
  const privateResult = new Proxy({}, { get() { throw Error('Result content accessed'); } });
  o.incoming({ id: 7, result: privateResult }); assert.equal(o.state(), 'busy');
  o.incoming({ id: '7', result: privateResult }); assert.equal(o.state(), 'idle');
});

test('disabled remote-control startup preserves local work tracking without reading remote identities', () => {
  const o = adapter.createObserver();
  o.outgoing({ id: 1, method: 'initialize', params: {} });
  o.incoming({ id: 1, result: {} });
  o.outgoing({ id: 2, method: 'config/read', params: { includeLayers: false } });
  const remote = { status: 'disabled', environmentId: null };
  for (const name of ['serverName', 'installationId']) Object.defineProperty(remote, name,
    { get() { throw Error('Remote identity accessed'); } });
  notify(o, 'remoteControl/status/changed', remote);
  assert.equal(o.state(), 'busy', 'A disabled remote connection does not complete pending local requests');
  o.incoming({ id: 2, result: {} });
  assert.equal(o.state(), 'idle');
  status(o, 'idle');
  turn(o, 'turn/started');
  notify(o, 'remoteControl/status/changed', remote);
  assert.equal(o.state(), 'busy', 'A disabled remote connection does not erase a local turn');
});

test('enabled, attached, missing and unreviewed remote-control evidence fails closed', () => {
  for (const params of [undefined, null, [], {}, { status: 'disabled' },
    { status: 'enabled', environmentId: null }, { status: 'connected', environmentId: null },
    { status: 'future', environmentId: null }, { status: 'disabled', environmentId: 'attached' }]) {
    const o = adapter.createObserver();
    notify(o, 'remoteControl/status/changed', params);
    assert.equal(o.state(), 'unknown');
    notify(o, 'remoteControl/status/changed', { status: 'disabled', environmentId: null });
    assert.equal(o.state(), 'unknown', 'A later disabled notice cannot clear unverified work');
  }
});

test('approval answers wait for server acknowledgment, and all threads must finish', () => {
  const o = adapter.createObserver(); status(o, 'idle');
  o.incoming({ id: 'approval', method: 'item/tool/requestUserInput', params: {} });
  o.outgoing({ id: 'approval', result: {} }); assert.equal(o.state(), 'busy');
  notify(o, 'serverRequest/resolved', { requestId: 'approval', threadId: 'thread-a' });
  assert.equal(o.state(), 'idle');
  notify(o, 'thread/status/changed', { threadId: 'subagent', status: { type: 'active', activeFlags: [] } });
  status(o, 'idle'); assert.equal(o.state(), 'busy');
});

test('missing identities, unknown work, lost replies, errors and malformed events fail closed', () => {
  for (const exercise of [
    o => o.outgoing({ id: 1, method: 'process/spawn', params: {} }),
    o => notify(o, 'thread/queue/changed', {}),
    o => notify(o, 'item/started', { threadId: 'thread-a' }),
    o => o.incoming({ id: 'unobserved', result: {} }),
    o => status(o, 'systemError'),
    o => { o.outgoing({ id: 1, method: 'turn/start', params: { threadId: 'thread-a' } }); o.incoming({ id: 1, error: {} }); },
    o => o.outgoing({ id: 1, method: 'turn/start', params: {} }),
    o => { for (let n = 0; n < 2; n++) o.incoming({ id: 1, method: 'item/tool/requestUserInput' }); },
    o => o.fail(),
  ]) {
    const o = adapter.createObserver(); exercise(o); assert.equal(o.state(), 'unknown');
    o.reset(); assert.equal(o.state(), 'idle');
  }
  const o = adapter.createObserver(); o.outgoing({ id: 1, method: 'model/list', params: {} });
  assert.equal(o.state(), 'busy', 'A missing reply never becomes idle by age');
});

function fixture(platform = 'linux', methods = {}) {
  let read, hold, depth = 0, progress = null, now = 0, funding = 'funded';
  const fence = require('./fixtures/cloudNativeFence.cjs').fenceFs(), timers = new Set();
  const manager = {
    initialized: true, fatalError: null, processExit: null, stdoutReaderFinished: false,
    proc: { pid: 42, killed: false, exitCode: null, stdin: { destroyed: false }, stdout: { destroyed: false, readableLength: 0 } },
    pendingRequests: new Map(), pendingNotifications: [], pendingTurnStartRequestIds: new Set(), pendingPrewarmedThreadStartRequestIds: new Set(),
    stdoutMessageReader: { getCurrentLineProgress: () => progress }, incomingLineProcessor: { getQueueDepth: () => depth },
    sendMessage(message) { return true; }, startCodexProcess() { this.editorlmIdleReset(); return { success: true }; },
    broadcastFatalError() {}, teardownProcess() {}, ...methods,
  };
  const context = { subscriptions: [] }, paths = [];
  const vscode = { commands: { registerCommand(name, fn) {
    if (name === '_editorlm.cloudIdle.codex') read = fn;
    else { assert.equal(name, '_editorlm.cloudIdle.codexHold'); hold = fn; }
    return { dispose() {} };
  } } };
  vm.runInNewContext(`(${adapter.install.toString()})(vscode,context,manager,${adapter.createObserver.toString()},createFundingReader)`, {
    createFundingReader: () => () => ({ state: funding }),
    vscode, context, manager, Map, Set,
    process: { platform, pid: 20, getgid: () => 1000, hrtime: { bigint: () => BigInt(now) * 1000000n } },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    require: name => {
      assert.equal(name, 'node:fs'); return { ...fence.api, readFileSync(path) {
        paths.push(path); assert.equal(path, '/proc/42/stat');
        return '42 (codex app) S ' + Array(18).fill('0').join(' ') + ' 12345 0';
      } };
    },
  });
  return { manager, context, paths, fence, timers,
    funding: value => { funding = value; },
    hold: (action, holdId = 'a'.repeat(64)) => JSON.parse(JSON.stringify(hold({ nonce, action, holdId }))),
    advance: value => { now += value; },
    read: request => JSON.parse(JSON.stringify(read(request ?? { nonce }))),
    depth: value => { depth = value; }, progress: value => { progress = value; } };
}

test('Codex lease is nonrenewable, cancellation cannot be undone and each native event vetoes synchronously', () => {
  for (const event of [
    f => f.manager.sendMessage({ id: 'r', method: 'model/list', params: {} }),
    f => f.manager.editorlmIdleObserve({ method: 'account/updated', params: {} }),
    f => f.manager.editorlmIdleObserve({ method: 'remoteControl/status/changed', params: { status: 'disabled', environmentId: null } }),
    f => f.manager.editorlmIdleUnknown(), f => f.manager.editorlmIdleReset(),
    f => f.manager.editorlmIdleOutgoing({ id: 'init', method: 'initialize', params: {} }),
    f => f.manager.startCodexProcess(), f => f.manager.teardownProcess(), f => f.manager.broadcastFatalError(),
  ]) {
    const f = fixture();
    const prepared = f.hold('prepare');
    assert.equal(prepared.state, 'idle'); assert.equal(prepared.fenceReady, true);
    assert.equal(prepared.remainingMs, 15000);
    const [[path, file]] = f.fence.files;
    assert.match(path, /-20-codex\.fifo$/);
    event(f); assert.ok(file.vetoes > 0, 'The veto must be written before returning to native work');
    assert.equal(f.hold('status').state, 'busy', 'A fast completed event cannot revive an invalidated hold');
    f.advance(1000); assert.equal(f.hold('prepare').remainingMs, 14000, 'A retry cannot renew the lease');
    f.advance(14000); assert.equal(f.hold('status').holdId, null); assert.equal(file.closed, true);
    assert.equal(f.hold('prepare').holdId, null); assert.equal(f.timers.size, 0);
  }
  const canceled = fixture(); canceled.hold('cancel'); assert.equal(canceled.hold('prepare').holdId, null);
});

test('Codex cannot hold unknown work, failed pipes close the provider writer and disposal closes a live lease', () => {
  const busy = fixture(); busy.manager.sendMessage({ id: 1, method: 'model/list', params: {} });
  assert.equal(busy.hold('prepare').holdId, null); assert.equal(busy.fence.files.size, 0);
  const missing = fixture(); missing.fence.fail('open');
  assert.equal(missing.hold('prepare').state, 'unknown'); assert.equal(missing.hold('status').fenceReady, false);
  const broken = fixture(); broken.hold('prepare'); broken.fence.fail('write');
  broken.manager.editorlmIdleObserve({ method: 'account/updated', params: {} });
  assert.equal([...broken.fence.files.values()][0].closed, true);
  assert.equal(broken.hold('status').state, 'unknown'); assert.equal(broken.hold('status').fenceReady, false);
  const disposed = fixture(); disposed.hold('prepare');
  for (const item of disposed.context.subscriptions) item.dispose();
  assert.equal([...disposed.fence.files.values()][0].closed, true); assert.equal(disposed.hold('prepare').state, 'unknown');
});

test('snapshot returns process identity only, and queued or partial native output blocks it', () => {
  const f = fixture();
  assert.deepEqual(f.read(), { schemaVersion: 1, nonce, state: 'idle', processes: [{ pid: 42, start: '12345' }] });
  f.depth(1); assert.equal(f.read().state, 'busy'); f.depth(0);
  f.progress({ bytesReceived: 1 }); assert.equal(f.read().state, 'busy'); f.progress(null);
  f.manager.proc.stdout.readableLength = 2; assert.equal(f.read().state, 'busy');
  f.manager.proc.stdout.readableLength = 0;
  f.manager.pendingNotifications.push({}); assert.equal(f.read().state, 'busy');
});

test('native send return values are preserved and corruption cannot authorize idle', () => {
  const f = fixture();
  assert.equal(f.manager.sendMessage({ id: 'r', method: 'model/list', params: {} }), true);
  assert.equal(f.read().state, 'busy'); f.manager.editorlmIdleObserve({ id: 'r', result: {} });
  assert.equal(f.read().state, 'idle'); f.manager.editorlmIdleUnknown(); assert.equal(f.read().state, 'unknown');
  assert.equal(f.manager.startCodexProcess().success, true); assert.equal(f.read().state, 'idle');
  f.manager.sendMessage = () => true; assert.equal(f.read().state, 'unknown');
  const changedHook = fixture(); changedHook.manager.editorlmIdleUnknown = () => {};
  assert.equal(changedHook.read().state, 'unknown');
  assert.equal(fixture('win32').read().state, 'unknown');
  for (const request of [{}, { nonce: 'invalid' }]) assert.equal(fixture().read(request).state, 'unknown');
});

test('disposing the observer restores native methods and invalidates evidence', () => {
  const f = fixture(); for (const item of f.context.subscriptions) item.dispose();
  assert.equal(f.read().state, 'unknown'); assert.equal(f.manager.sendMessage({}), true);
  assert.equal(f.manager.editorlmIdleObserve, undefined);
  assert.equal(f.manager.editorlmIdleUnknown, undefined); assert.equal(f.manager.editorlmIdleReset, undefined);
});

const source = process.env.EDITORLM_CODEX_TEST_BUNDLE;
test('pinned initialization writes and replies are observed despite bypassing normal routing',
  { skip: !source && 'Pass EDITORLM_CODEX_TEST_BUNDLE for native initialization checks' }, () => {
    const patched = adapter.patch(fs.readFileSync(source, 'utf8'));
    const begin = patched.indexOf('handleIncomingMessage(e){');
    const handler = vm.runInNewContext('({' + patched.slice(begin, patched.indexOf('routeIncomingMessage(e,r=e){', begin)) + '})',
      { B6e: 'initialize-request', Rb: 'synthetic-agent' }).handleIncomingMessage;
    const at = patched.indexOf('this.editorlmIdleOutgoing?.(r),this.recordLastOutboundMethod(r.method),e.stdin.destroyed?');
    assert.ok(at > 0);
    const send = vm.runInNewContext('(function(r,e){' + patched.slice(at, patched.indexOf('}return{success:!0}', at)) + '})');
    for (const failure of [false, true]) {
      const f = fixture(), m = f.manager, writes = [];
      m.initialized = false;
      Object.assign(m, { logger: { info() {} }, userAgentProvider: { setUserAgent() {} },
        providers: new Map(), flushPendingNotifications() {}, recordLastOutboundMethod() {},
        createProcessError: message => Error(message) });
      send.call(m, { id: 'initialize-request', method: 'initialize', params: {} },
        { stdin: { destroyed: false, write: line => writes.push(JSON.parse(line)) } });
      assert.equal(writes.length, 1); assert.equal(f.read().state, 'unknown', 'Before native initialization readiness is unavailable');
      handler.call(m, failure ? { id: 'initialize-request', error: { message: 'synthetic' } }
        : { id: 'initialize-request', result: {} });
      assert.equal(f.read().state, failure ? 'unknown' : 'idle');
    }
  });

test('actual pinned dispatcher observes optional requests and notifications hidden from views',
  { skip: !source && 'Pass EDITORLM_CODEX_TEST_BUNDLE for native dispatcher checks' }, () => {
    const patched = adapter.patch(fs.readFileSync(source, 'utf8'));
    const method = (start, end) => {
      const at = patched.indexOf(start); assert.ok(at >= 0);
      return vm.runInNewContext('({' + patched.slice(at, patched.indexOf(end, at)) + '})', {
        uK: value => value, R4: () => true, hf: value => value?.threadId ?? value?.thread?.id,
        hO: value => value?.thread, fO: () => false, ff: value => value, UKt: () => false,
      });
    };
    const { sendMessage } = method('sendMessage(e,r){', 'finishProcessExitIfReady(){');
    const { sendProviderRequest } = method('sendProviderRequest(e,r,n,o,i,s){', 'sendNotification(e,r){');
    const { sendResponse } = method('sendResponse(e,r){', 'snoozeRequestUserInputAutoResolution(e,r){');
    const { routeIncomingMessage } = method('routeIncomingMessage(e,r=e){', 'isMcpResponseMessage(e){');
    const f = fixture('linux', { sendMessage }), manager = f.manager, lines = [];
    Object.assign(manager, { logger: { warning() {}, error() {} }, isProcessAlive: () => true,
      recordLastOutboundMethod() {}, providers: new Map(), internalNotificationHandlers: new Set(), ephemeralThreadTimeouts: new Map(),
      turnCwds: { track() {}, observeResponse() {}, observeServerRequest() {}, observeCommandStarted() {}, observeClientResponse() {} },
      prewarmedThreads: { publishThreadStarted() {}, suppressThreadStarted: () => true },
      requestUserInputAutoResolutionCoordinator: { observeServerRequest() {}, observeServerNotification() {}, stopTrackingRequest() {} },
      isMcpResponseMessage: value => 'id' in value && ('result' in value || 'error' in value),
      isMcpRequestMessage: value => typeof value.method === 'string' && 'id' in value,
      isMcpNotificationMessage: value => typeof value.method === 'string' && !('id' in value),
    });
    manager.proc.stdin.write = value => { lines.push(JSON.parse(value)); return true; };
    sendProviderRequest.call(manager, 'provider', 'r', 'model/list', {}, false, false);
    assert.equal(manager.pendingRequests.size, 0, 'The native map is optional');
    assert.equal(f.read().state, 'busy', 'Our map still waits for the actual reply');
    assert.equal(lines[0].id, 'provider:r');
    routeIncomingMessage.call(manager, { id: 'provider:r', result: {} });
    assert.equal(f.read().state, 'idle');
    const hidden = routeIncomingMessage.call(manager,
      { method: 'thread/started', params: { thread: { id: 'hidden', status: { type: 'active' } } } });
    assert.equal(hidden.routeKind, 'notification_dropped_prewarmed_thread_started');
    assert.equal(f.read().state, 'busy', 'Prewarmed/hidden threads are still tracked');
    routeIncomingMessage.call(manager, { method: 'thread/status/changed', params: { threadId: 'hidden', status: { type: 'idle' } } });
    assert.equal(f.read().state, 'idle');
    const denials = [];
    manager.providers.set('provider', { onResult: value => denials.push(value) });
    for (const funding of ['draining', 'unknown']) {
      f.funding(funding);
      for (const method of ['turn/start', 'thread/start', 'process/spawn', 'thread/realtime/start', 'unreviewed/action']) {
        const before = lines.length;
        sendProviderRequest.call(manager, 'provider', 'denied', method, {}, false, false);
        assert.equal(lines.length, before, 'A denied start must never reach native stdin');
        assert.equal(denials.at(-1).id, 'denied'); assert.equal(denials.at(-1).error.data.code, 'editorlm_funding_required');
        assert.equal(manager.pendingTurnStartRequestIds.size, 0);
      }
      sendProviderRequest.call(manager, 'provider', 'read', 'model/list', {}, false, false);
      assert.equal(lines.at(-1).method, 'model/list');
      routeIncomingMessage.call(manager, { id: 'provider:read', result: {} });
      routeIncomingMessage.call(manager, { id: 'approval', method: 'item/tool/requestUserInput', params: {} });
      sendResponse.call(manager, 'approval', { answers: {} });
      assert.equal(lines.at(-1).id, 'approval', 'Existing work can still receive its approval response');
      routeIncomingMessage.call(manager, { method: 'serverRequest/resolved', params: { requestId: 'approval' } });
    }
    f.funding('grace');
    sendProviderRequest.call(manager, 'provider', 'grace-turn', 'turn/start', { threadId: 'hidden' }, false, false);
    assert.equal(lines.at(-1).method, 'turn/start', 'Approved outage grace still permits work');
  });

test('pinned Codex source accepts exact preparation only and keeps original bytes recoverable',
  { skip: !source && 'Pass EDITORLM_CODEX_TEST_BUNDLE for pinned source checks' }, () => {
    const original = fs.readFileSync(source, 'utf8');
    assert.equal(createHash('sha256').update(original).digest('hex'), adapter.originalHash);
    const patched = adapter.patch(original); new vm.Script(patched);
    assert.equal(adapter.patch(patched), patched); assert.equal(adapter.strip(patched), original);
    assert.throws(() => adapter.patch(original + '\n'), /Unknown pinned/);
    assert.ok(patched.indexOf('/*EDITORLM-CODEX-ACTIVITY-0*/') < patched.indexOf('S=y.startCodexProcess()'));
  });

const novemberSource = process.env.EDITORLM_CODEX_NOV24_ACTIVITY_FIXTURE;
test('Codex 26.1117 native dispatcher preserves funding denial and tracks hidden work',
  { skip: !novemberSource }, () => {
    const original = fs.readFileSync(novemberSource, 'utf8');
    assert.equal(createHash('sha256').update(original).digest('hex'), adapter.currentHash);
    const patched = adapter.patch(original); new vm.Script(patched);
    assert.equal(adapter.strip(patched), original); assert.equal(adapter.patch(patched), patched);
    const method = (start, end) => {
      const at = patched.indexOf(start); assert.ok(at >= 0, start);
      return vm.runInNewContext('({' + patched.slice(at, patched.indexOf(end, at)) + '})', {
        BZ: value => value, jN: () => false, ng: value => value, fb: () => null,
        zN: () => null, og: value => value?.threadId ?? value?.thread?.id,
        Dlr: () => false,
      });
    };
    const { sendMessage } = method('sendMessage(t,r){', 'finishProcessExitIfReady(){');
    const { sendProviderRequest } = method('sendProviderRequest(t,r,n,o,i,s){', 'sendNotification(t,r){');
    const { routeIncomingMessage } = method('routeIncomingMessage(t,r=t){', 'isMcpResponseMessage(t){');
    const f = fixture('linux', { sendMessage }), manager = f.manager, lines = [], denials = [];
    Object.assign(manager, { logger: { warning() {}, error() {} }, isProcessAlive: () => true,
      recordLastOutboundMethod() {}, providers: new Map([['provider', { onResult: value => denials.push(value) }]]),
      internalRequests: new Map(), internalNotificationHandlers: new Set(), ephemeralThreadTimeouts: new Map(),
      turnCwds: { track() {}, observeResponse() {}, observeServerRequest() {}, observeCommandStarted() {} },
      prewarmedThreads: { publishThreadStarted() {}, suppressThreadStarted: () => true },
      requestUserInputAutoResolutionCoordinator: { observeServerRequest() {}, observeServerNotification() {} },
      isMcpResponseMessage: value => 'id' in value && ('result' in value || 'error' in value),
      isMcpRequestMessage: value => typeof value.method === 'string' && 'id' in value,
      isMcpNotificationMessage: value => typeof value.method === 'string' && !('id' in value),
    });
    manager.proc.stdin.write = value => { lines.push(JSON.parse(value)); return true; };
    sendProviderRequest.call(manager, 'provider', 'model', 'model/list', {}, false, false);
    assert.equal(lines.at(-1).method, 'model/list'); assert.equal(f.read().state, 'busy');
    routeIncomingMessage.call(manager, { id: 'provider:model', result: {} });
    assert.equal(f.read().state, 'idle');
    routeIncomingMessage.call(manager, { method: 'thread/started', params: { thread: { id: 'hidden', status: { type: 'active' } } } });
    assert.equal(f.read().state, 'busy');
    routeIncomingMessage.call(manager, { method: 'thread/status/changed', params: { threadId: 'hidden', status: { type: 'idle' } } });
    assert.equal(f.read().state, 'idle');
    f.funding('draining'); const count = lines.length;
    for (const name of ['turn/start', 'thread/start', 'process/spawn']) {
      sendProviderRequest.call(manager, 'provider', 'denied', name, {}, false, false);
      assert.equal(lines.length, count); assert.equal(denials.at(-1).error.data.code, 'editorlm_funding_required');
    }
    sendProviderRequest.call(manager, 'provider', 'model2', 'model/list', {}, false, false);
    assert.equal(lines.at(-1).method, 'model/list');
  });
