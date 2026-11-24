'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const adapter = require('../infrastructure/azure/cloud-claude-activity.cjs');
const login = require('../infrastructure/azure/cloud-claude-login.cjs');
const fundingAdapter = require('../infrastructure/azure/cloud-claude-funding.cjs');
const nonce = '00000000-0000-4000-8000-000000000000';

function fixture(platform = 'linux', methods = {}) {
  const stream = () => ({ queue: [], isDone: false, started: true, readResolve() {}, enqueue(value) { this.queue.push(value); } });
  const fence = require('./fixtures/cloudNativeFence.cjs').fenceFs();
  const channel = { turnComplete: true, editorlmSettled: true, editorlmFreshLaunch: false, editorlmFreshIdle: false,
    outstandingSendUuids: [], queuedCommandUuids: new Set(),
    runningBackgroundTasks: 0, editorlmAllBackgroundTasks: 0, cliViaProcessWrapper: false,
    remoteControlState: { status: 'disconnected' }, editorlmPid: 123, in: stream(),
    query: { cleanupPerformed: false, initializeHasBeenWritten: true, inputStream: stream(),
      resultReceived: true, runEnded: true, editorlmInputsWritten: 1,
      pendingControlResponses: new Map(), cancelControllers: new Map(), pendingMcpResponses: new Map(), sessionState: 'idle' } };
  const comm = { shutDown: false, channels: new Map([['private-channel', channel]]),
    async fromClient(value) { return value; }, async launchClaude(value) { return value; }, async runLogin(value) { return value; },
    fromClientStream: stream(),
    claudeProcesses: new Map([[123, '987654']]), pendingChannels: new Map(), pendingChannelOps: new Map(),
    abortControllers: new Map(), outstandingRequests: new Map(), designLoginRuns: new Map(),
    activeOAuthQuery: null, pendingLogin: null, ...methods };
  const manager = { allComms: new Set([comm]), ownLogoutInFlight: false };
  let read, hold, disposed = false, now = 0;
  const timers = new Map(); let nextTimer = 0;
  const context = { subscriptions: [] };
  let fundingState = { state: 'funded' };
  const vscode = { commands: { registerCommand(name, handler) {
    if (name === adapter.command) read = handler;
    else { assert.equal(name, '_editorlm.cloudIdle.claudeHold'); hold = handler; }
    return { dispose() { disposed = true; } };
  } } };
  // Execute the exact embedded function, with a synthetic platform only. It
  // receives no fs, network, provider, command-execution or chat-content API.
  vm.runInNewContext(`(${adapter.install.toString()})(vscode, context, manager, createReader, createGate)`,
    { vscode, context, manager, Map, Set, process: { platform, pid: 20, getgid: () => 1000, hrtime: { bigint: () => BigInt(now) * 1000000n } },
      createReader: () => () => fundingState, createGate: require('../infrastructure/azure/cloud-claude-funding.cjs').createGate,
      require: name => { assert.equal(name, 'node:fs'); return fence.api; },
      setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
      clearTimeout: id => timers.delete(id) });
  return { channel, comm, manager, context, fence, get disposed() { return disposed; },
    funding: value => { fundingState = value; },
    hold: (action, holdId = 'a'.repeat(64)) => JSON.parse(JSON.stringify(hold({ nonce, action, holdId }))),
    advance: () => { now += 15000; for (const callback of [...timers.values()]) callback(); },
    read: (request = { nonce }) => JSON.parse(JSON.stringify(read(request))) };
}

test('completed native channels emit only challenge and process metadata', () => {
  const f = fixture();
  for (const object of [f.channel, f.channel.query, f.comm, f.manager]) {
    for (const key of ['messages', 'history', 'cwd', 'sessionId', 'credentials']) {
      Object.defineProperty(object, key, { get() { throw Error('Private material was accessed'); } });
    }
  }
  assert.deepEqual(f.read(), { schemaVersion: 1, nonce, state: 'idle', processes: [{ pid: 123, start: '987654' }] });
  f.context.subscriptions[0].dispose(); assert.equal(f.disposed, true);
});

test('native admission holds a raced request without losing its arguments, receiver or result', async () => {
  const f = fixture(), holdId = 'a'.repeat(64);
  assert.equal(f.hold('prepare').holdId, holdId);
  const message = { private: 'not inspected by adapter' };
  let finished = false;
  const pending = f.comm.fromClient(message).then(value => { finished = true; assert.equal(value, message); });
  await Promise.resolve(); assert.equal(finished, false);
  assert.equal(f.read().state, 'busy');
  assert.equal(f.hold('status').state, 'busy');
  f.hold('cancel', 'b'.repeat(64));
  await Promise.resolve(); assert.equal(finished, false);
  f.hold('cancel'); await pending;
  assert.equal(finished, true); assert.equal(f.hold('status').holdId, null);
});

test('all reviewed entry methods and newly opened native surfaces use the same lease', async () => {
  const f = fixture();
  f.hold('prepare');
  const calls = [];
  const other = { ...f.comm };
  for (const name of ['fromClient', 'launchClaude', 'runLogin']) other[name] = async function (value) {
    assert.equal(this, other); calls.push(value); return value;
  };
  f.manager.allComms.add(other);
  const pending = ['fromClient', 'launchClaude', 'runLogin'].map(name => other[name](name));
  await Promise.resolve(); assert.deepEqual(calls, []);
  f.advance();
  assert.deepEqual(await Promise.all(pending), ['fromClient', 'launchClaude', 'runLogin']);
  assert.deepEqual(calls, ['fromClient', 'launchClaude', 'runLogin']);
});

test('lease expiry or disposal resumes calls exactly once and preserves native errors', async () => {
  for (const end of ['expire', 'dispose']) {
    const f = fixture(); let calls = 0;
    const error = Error('original native failure');
    const other = { ...f.comm, async fromClient() { calls++; throw error; } };
    // Make the second native surface idle without duplicating a process.
    other.channels = new Map(); other.claudeProcesses = new Map();
    f.manager.allComms.add(other);
    assert.equal(f.hold('prepare').state, 'idle');
    const pending = other.fromClient();
    const checked = assert.rejects(pending, value => value === error);
    if (end === 'expire') f.advance(); else for (const item of f.context.subscriptions) item.dispose();
    await checked; assert.equal(calls, 1);
    f.advance(); assert.equal(calls, 1);
  }
});

test('busy channels, changed entry methods and overlapping leases cannot authorize preparation', () => {
  const f = fixture(); f.channel.turnComplete = f.channel.editorlmSettled = false;
  assert.equal(f.hold('prepare').holdId, null);
  f.channel.turnComplete = f.channel.editorlmSettled = true;
  assert.equal(f.hold('prepare').holdId, 'a'.repeat(64));
  assert.equal(f.hold('prepare', 'b'.repeat(64)).holdId, 'a'.repeat(64));
  f.hold('cancel'); f.comm.launchClaude = async () => {};
  assert.equal(f.hold('prepare').state, 'unknown');
  assert.equal(f.hold('prepare').holdId, null);
});

test('new unused channels and settled error results can idle without changing the native success flag', () => {
  const failed = fixture(); failed.channel.turnComplete = false;
  assert.equal(failed.read().state, 'idle');
  assert.equal(failed.hold('prepare').fenceReady, true);
  failed.hold('cancel');
  const fresh = fixture(), channel = fresh.channel;
  channel.turnComplete = channel.editorlmSettled = false;
  channel.editorlmFreshLaunch = channel.editorlmFreshIdle = true;
  Object.assign(channel.query, { resultReceived: false, runEnded: false, editorlmInputsWritten: 0 });
  assert.equal(fresh.read().state, 'idle');
  for (const [object, key, value] of [
    [channel, 'editorlmFreshLaunch', false], [channel, 'editorlmFreshIdle', false],
    [channel.query, 'editorlmInputsWritten', 1], [channel.query, 'sessionState', 'busy'],
    [channel.query, 'initializeHasBeenWritten', false], [channel, 'editorlmAllBackgroundTasks', 1],
  ]) {
    const previous = object[key]; object[key] = value;
    assert.notEqual(fresh.read().state, 'idle', key); object[key] = previous;
  }
});

test('cancel before a delayed prepare and replay after expiry cannot create a fresh lease', () => {
  const f = fixture();
  f.hold('cancel'); assert.equal(f.hold('prepare').holdId, null);
  const next = 'b'.repeat(64);
  assert.equal(f.hold('prepare', next).remainingMs, 15000);
  f.advance(); assert.equal(f.hold('prepare', next).holdId, null);
  assert.equal(f.hold('prepare', 'c'.repeat(64)).remainingMs, 15000);
});

test('a held native entry or stream write sets the kernel veto before dispatch', async () => {
  const f = fixture(); assert.equal(f.hold('prepare').fenceReady, true);
  const file = [...f.fence.files.values()][0];
  const pending = f.comm.fromClient({ opaque: true });
  assert.equal(file.vetoes, 1);
  f.channel.in.enqueue({ opaque: true });
  f.channel.query.inputStream.enqueue({ opaque: true });
  assert.equal(file.vetoes, 3);
  f.hold('cancel'); await pending; assert.equal(file.closed, true);
});

test('missing or unsafe FIFO cannot arm and a failed veto closes its writer', async () => {
  for (const fault of ['open', 'parent-link']) {
    const f = fixture(); f.fence.fail(fault);
    assert.equal(f.hold('prepare').fenceReady, false); assert.equal(f.hold('status').holdId, null);
  }
  const f = fixture(); f.hold('prepare'); f.fence.fail('write');
  const pending = f.comm.fromClient({ opaque: true });
  assert.equal([...f.fence.files.values()][0].closed, true);
  assert.equal(f.hold('status').state, 'unknown');
  f.hold('cancel'); await pending;
});

test('pending user messages, tools, permissions, requests and ambient tasks block idle', () => {
  const mutations = [
    f => { f.channel.turnComplete = f.channel.editorlmSettled = false; },
    f => { f.channel.query.resultReceived = false; },
    f => { f.channel.query.runEnded = false; },
    f => { f.channel.outstandingSendUuids.push('private-message'); },
    f => { f.channel.queuedCommandUuids.add('queued-command'); },
    f => { f.channel.runningBackgroundTasks = 1; },
    f => { f.channel.editorlmAllBackgroundTasks = 1; },
    f => { f.manager.ownLogoutInFlight = true; },
    f => { f.comm.activeOAuthQuery = {}; },
    f => { f.comm.pendingLogin = {}; },
    f => { f.comm.fromClientStream.queue.push({}); },
    f => { f.comm.fromClientStream.readResolve = undefined; },
    f => { f.channel.in.readResolve = undefined; },
    f => { f.channel.query.inputStream.readResolve = undefined; },
    f => { f.channel.query.sessionState = 'requires_action'; },
    ...['pendingControlResponses', 'cancelControllers', 'pendingMcpResponses']
      .map(name => f => { f.channel.query[name].set('pending', {}); }),
    ...['pendingChannels', 'pendingChannelOps', 'abortControllers', 'outstandingRequests', 'designLoginRuns']
      .map(name => f => { f.comm[name].set('private', {}); }),
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    assert.deepEqual(f.read(), { schemaVersion: 1, nonce, state: 'busy', processes: [] });
  }
});

test('unmapped processes, wrappers, remote sessions, malformed state and duplicate PIDs stay unknown', () => {
  const mutations = [
    f => { f.comm.claudeProcesses.set(124, 'new-start'); },
    f => { f.comm.claudeProcesses.set(123, undefined); },
    f => { f.channel.editorlmPid = 0; },
    f => { f.channel.editorlmPid = 124; },
    f => { f.channel.cliViaProcessWrapper = true; },
    f => { f.channel.remoteControlState.status = 'connected'; },
    f => { f.channel.editorlmAllBackgroundTasks = -1; },
    f => { delete f.channel.editorlmAllBackgroundTasks; },
    f => { delete f.channel.editorlmSettled; },
    f => { delete f.channel.editorlmFreshLaunch; },
    f => { delete f.channel.editorlmFreshIdle; },
    f => { f.channel.query.editorlmInputsWritten = Number.MAX_SAFE_INTEGER + 1; },
    f => { f.channel.query.editorlmInputsWritten = -1; },
    f => { delete f.channel.query.resultReceived; },
    f => { delete f.channel.query.runEnded; },
    f => { f.comm.shutDown = true; },
    f => { f.comm.pendingChannels = []; },
    f => { f.comm.channels.set('duplicate', { ...f.channel }); },
    f => { f.manager.allComms.add({ ...f.comm }); },
    f => { f.comm.channels.clear(); },
    f => { f.channel.query.sessionState = undefined; },
    f => { f.comm.fromClientStream.isDone = true; },
    f => { f.channel.query.inputStream.hasError = Error('synthetic'); },
    f => { for (let i = 0; i < 257; i++) f.comm.pendingChannels.set(i, {}); },
  ];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    assert.deepEqual(f.read(), { schemaVersion: 1, nonce, state: 'unknown', processes: [] });
  }
});

test('challenge errors and unsupported platform do not produce idle evidence', () => {
  assert.equal(fixture('win32').read().state, 'unknown');
  for (const request of [null, {}, { nonce: 'bad' }, { nonce: 17 }]) {
    assert.deepEqual(fixture().read(request), { schemaVersion: 1, nonce: null, state: 'unknown', processes: [] });
  }
});

test('all current surfaces must be idle and process metadata is ordered', () => {
  const f = fixture(), other = fixture();
  other.channel.editorlmPid = 122;
  other.comm.claudeProcesses = new Map([[122, '765']]);
  f.manager.allComms.add(other.comm);
  assert.deepEqual(f.read().processes, [{ pid: 122, start: '765' }, { pid: 123, start: '987654' }]);
  other.channel.turnComplete = other.channel.editorlmSettled = false;
  assert.equal(f.read().state, 'busy');
  f.manager.allComms.clear(); assert.equal(f.read().state, 'idle');
});

test('unknown extension source is rejected without a best-effort patch', () => {
  assert.throws(() => adapter.patch('P$1=V,$.subscriptions.push(V)'), /Unknown pinned/);
});

const source = process.env.EDITORLM_CLAUDE_TEST_BUNDLE;
const currentSource = process.env.EDITORLM_CLAUDE_CURRENT_TEST_BUNDLE;
test('Claude 2.1.294 retains login, exact native completion and paired funding preparation',
  { skip: !currentSource || createHash('sha256').update(fs.readFileSync(currentSource)).digest('hex') !== adapter.currentHash }, () => {
    const original = fs.readFileSync(currentSource, 'utf8');
    assert.equal(createHash('sha256').update(original).digest('hex'), adapter.currentHash);
    const patched = adapter.patch(login.patch(original));
    new vm.Script(patched);
    assert.equal(adapter.patch(patched), patched);
    assert.equal(login.patch(patched), patched);
    assert.equal(login.strip(adapter.strip(patched)), original);
    assert.ok(patched.includes('_editorlm.cloudIdle.claude'));
    assert.ok(original.includes('var w1=C(require("vscode"))'));
    const begin = '/*EDITORLM-CLAUDE-ACTIVITY-0*/', end = '/*EDITORLM-CLAUDE-ACTIVITY-0-END*/';
    const activation = patched.slice(patched.indexOf(begin) + begin.length, patched.indexOf(end));
    const registrations = new Map(), context = { subscriptions: [] };
    vm.runInNewContext(activation, { w1: { commands: { registerCommand(name, fn) {
      registrations.set(name, fn); return { dispose() {} }; } } }, $: context,
      V: { allComms: new Set(), ownLogoutInFlight: false }, process: { platform: 'win32' },
      require, setTimeout, clearTimeout, Map, Set });
    assert.ok(registrations.has('_editorlm.cloudIdle.claude'));
    for (const item of context.subscriptions) item.dispose?.();
    assert.throws(() => adapter.patch(original + '\n// drift'), /Unknown pinned/);
    const native = vm.runInNewContext('(' + original.slice(original.indexOf('function bc1('), original.indexOf('function kc1(')) + ')');
    assert.equal(native(false, { type: 'result' }, 0, 0), true);
    assert.equal(native(false, { type: 'result' }, 1, 0), false);
    assert.equal(native(false, { type: 'result' }, 0, 1), false);
    assert.equal(native(true, { type: 'result', is_error: true }, 0, 0), false);
    assert.equal(native(true, { type: 'command_lifecycle', state: 'started' }, 0, 0), false);
    assert.equal(native(true, { type: 'system', subtype: 'session_state_changed', state: 'busy' }, 0, 0), false);
    assert.equal(native(true, { type: 'system', subtype: 'background_tasks_changed' }, 0, 1), false);
    const funding = require('../infrastructure/azure/cloud-claude-funding.cjs');
    const webview = fs.readFileSync(require('node:path').join(require('node:path').dirname(currentSource), 'webview/index.js'), 'utf8');
    assert.equal(createHash('sha256').update(webview).digest('hex'), funding.currentHash);
    const changed = funding.patch(webview);
    assert.equal(funding.patch(changed), changed);
    assert.equal(funding.strip(changed), webview);
    assert.throws(() => funding.patch(webview + '\n// drift'), /Unknown pinned/);
  });
test('Claude 2.1.331 retains manual login, native activity and funding in the pinned distribution',
  { skip: !currentSource || createHash('sha256').update(fs.readFileSync(currentSource)).digest('hex') !== adapter.latestHash }, () => {
    const original = fs.readFileSync(currentSource, 'utf8');
    const patched = adapter.patch(login.patch(original));
    new vm.Script(patched);
    assert.equal(adapter.patch(patched), patched);
    assert.equal(login.patch(patched), patched);
    assert.equal(login.strip(adapter.strip(patched)), original);
    assert.match(patched, /_editorlm\.cloudIdle\.claude/);
    assert.match(patched, /await bh\(this\.openURL\(o\),n\)/);
    assert.throws(() => adapter.patch(original + '\n// drift'), /Unknown pinned/);
    const funding = require('../infrastructure/azure/cloud-claude-funding.cjs');
    const webview = fs.readFileSync(require('node:path').join(require('node:path').dirname(currentSource), 'webview/index.js'), 'utf8');
    assert.equal(createHash('sha256').update(webview).digest('hex'), funding.latestHash);
    const changed = funding.patch(webview);
    assert.equal(funding.patch(changed), changed);
    assert.equal(funding.strip(changed), webview);
    assert.match(changed, /editorlm_funding_check/);
    assert.throws(() => funding.patch(webview + '\n// drift'), /Unknown pinned/);
  });
test('pinned SDK proves fresh idle, error completion and invalidation by a later send',
  { skip: !source && 'Pass EDITORLM_CLAUDE_TEST_BUNDLE to exercise the pinned SDK' }, async () => {
    const original = fs.readFileSync(source, 'utf8'), patched = adapter.patch(original);
    const region = index => {
      const begin = `/*EDITORLM-CLAUDE-ACTIVITY-${index}*/`, end = `/*EDITORLM-CLAUDE-ACTIVITY-${index}-END*/`;
      const start = patched.indexOf(begin); assert.ok(start >= 0);
      return patched.slice(start + begin.length, patched.indexOf(end, start));
    };
    const globals = { Map, Set, I4() {}, m4: JSON.stringify, MJ: class extends Error {},
      s6: (values, predicate) => values.filter(predicate).length };
    const NativeStream = vm.runInNewContext('(' + original.slice(original.indexOf('class xz{'), original.indexOf('function mu1(')) + ')');
    const method = (start, end) => {
      const at = patched.indexOf(start); assert.ok(at >= 0);
      return vm.runInNewContext('({' + patched.slice(at, patched.indexOf(end, at)) + '})', globals);
    };
    const { streamInput } = method('async streamInput($)', 'endRun(){');
    const { readMessages } = method('async readMessages(){', 'async handleControlRequest(');
    const { endRun } = method('endRun(){', 'armRunEndCeiling(){');
    const { transportMessage } = method('transportMessage($,J,Q,X){', 'async shutdown(){');
    const reducers = original.slice(original.indexOf('function Sc1('), original.indexOf('function Ka0('));
    const ackStart = original.indexOf('if(U1.type==="result"){let W4=U1.user_message_uuid;');
    assert.ok(ackStart >= 0);
    const acknowledgment = original.slice(ackStart, original.indexOf('if(U1.type==="result"&&!nT(U1))', ackStart));
    const observe = vm.runInNewContext(`(()=>{${reducers};return (W1,U1)=>{
      ${acknowledgment}
      if(U1.type==="system"&&U1.subtype==="background_tasks_changed") {${region(3)}}
      bc1(W1.queuedCommandUuids,U1);${region(7)}void 0;
    }})()`, globals);
    for (const event of [
      { type: 'assistant' }, { type: 'stream_event' }, { type: 'command_lifecycle', state: 'started' },
      { type: 'system', subtype: 'status' }, { type: 'system', subtype: 'unreviewed' },
      { type: 'system', subtype: 'background_tasks_changed', tasks: [{ ambient: true }] },
    ]) {
      const candidate = fixture(), item = candidate.channel;
      Object.assign(item, { editorlmFreshLaunch: true, editorlmFreshIdle: true, editorlmSettled: false, turnComplete: false });
      Object.assign(item.query, { editorlmInputsWritten: 0, resultReceived: false, runEnded: false });
      assert.equal(candidate.read().state, 'idle');
      observe(item, event);
      observe(item, { type: 'system', subtype: 'session_state_changed', state: 'idle' });
      assert.equal(candidate.read().state, 'busy', 'Unreviewed activity cannot regain the unused-channel shortcut');
      for (const disposable of candidate.context.subscriptions) disposable.dispose();
    }
    const f = fixture(), channel = f.channel, query = channel.query;
    // Exact patched constructors and native consumers, with only their wire
    // transport replaced. No installed extension or provider is executed.
    Object.assign(channel, vm.runInNewContext('({' + region(1) + '})', { L: { outstandingSendUuids: [] }, J: undefined, z: false }));
    channel.editorlmPid = 123;
    Object.assign(query, vm.runInNewContext('new (class {' + region(4) + '})()'));
    query.sessionState = undefined;
    channel.in = new NativeStream(); query.inputStream = new NativeStream();
    const wire = new NativeStream(), writes = [];
    Object.assign(query, { transport: { readMessages: () => wire, write: value => { writes.push(value); }, endInput() {} },
      clearRunEndCeiling() {}, armRunEndCeiling() {}, hasBidirectionalNeeds: () => true, endRun,
      waitForRunEnd: async () => {}, cleanup() { this.cleanupPerformed = true; } });
    const consumed = (async () => { for await (const message of query.inputStream) observe(channel, message); })();
    const reading = readMessages.call(query), writing = streamInput.call(query, channel.in);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    try {
      wire.enqueue({ type: 'system', subtype: 'init' });
      wire.enqueue({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
      await tick();
      assert.equal(query.editorlmInputsWritten, 0); assert.equal(channel.turnComplete, false);
      assert.equal(f.read().state, 'idle');
      const message = { type: 'user', uuid: 'first', message: { content: 'synthetic input' } };
      transportMessage.call(f.comm, 'private-channel', message, false, false);
      assert.equal(f.read().state, 'busy', 'Direct delivery must block before the input counter increments');
      await tick();
      assert.equal(query.editorlmInputsWritten, 1); assert.deepEqual(JSON.parse(writes[0]), message);
      assert.equal(f.read().state, 'busy');
      wire.enqueue({ type: 'system', subtype: 'session_state_changed', state: 'busy' });
      wire.enqueue({ type: 'result', is_error: true, subtype: 'error', errors: ['synthetic failure'], user_message_uuid: 'first' });
      await tick();
      assert.equal(channel.turnComplete, false, 'Native success semantics stay unchanged');
      assert.equal(channel.editorlmSettled, true); assert.equal(query.resultReceived, true);
      assert.equal(f.read().state, 'busy', 'A result cannot override SDK busy state');
      wire.enqueue({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
      await tick(); assert.equal(query.runEnded, true); assert.equal(f.read().state, 'idle');
      assert.equal(f.hold('prepare').fenceReady, true);
      transportMessage.call(f.comm, 'private-channel', { ...message, uuid: 'second' }, false, false);
      assert.ok([...f.fence.files.values()][0].vetoes > 0);
      assert.equal(channel.editorlmSettled, false); assert.equal(f.read().state, 'busy');
      f.hold('cancel'); await tick();
      assert.equal(query.editorlmInputsWritten, 2); assert.equal(query.resultReceived, false);
      wire.enqueue({ type: 'result', is_error: true, subtype: 'error', errors: [], user_message_uuid: 'second' });
      await tick(); assert.equal(f.read().state, 'idle');
      wire.enqueue({ type: 'command_lifecycle', state: 'started', command_uuid: 'new-command' });
      await tick(); assert.equal(f.read().state, 'busy');
      wire.enqueue({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
      await tick(); assert.equal(f.read().state, 'busy', 'A later idle event cannot erase an unfinished command');
    } finally {
      channel.in.done(); wire.done(); await Promise.all([writing, reading, consumed]);
      for (const item of f.context.subscriptions) item.dispose();
    }
  });

test('pinned cached source: exact anchors, login composition, idempotence and native completion semantics',
  { skip: !source && 'Pass EDITORLM_CLAUDE_TEST_BUNDLE to check the reviewed cached distribution' }, () => {
    const original = fs.readFileSync(source, 'utf8');
    assert.equal(createHash('sha256').update(original).digest('hex'), adapter.originalHash);
    const patched = adapter.patch(original);
    new vm.Script(patched); // Syntax validation only: never execute the vendor extension.
    assert.equal(adapter.patch(patched), patched);
    assert.equal(adapter.strip(patched), original);
    const withLogin = adapter.patch(login.patch(original));
    assert.equal(login.patch(patched), withLogin);
    assert.equal(login.patch(withLogin), withLogin);
    assert.equal(adapter.patch(withLogin), withLogin);
    assert.equal(login.strip(adapter.strip(withLogin)), original);
    assert.throws(() => adapter.patch(original + '\n// unknown change'), /Unknown pinned/);

    // Use the actual pinned implementation instead of an invented completion
    // model. A successful result alone is insufficient while work is queued.
    const native = vm.runInNewContext('(' + original.slice(original.indexOf('function Sc1('), original.indexOf('function bc1(')) + ')');
    assert.equal(native(false, { type: 'result' }, 0, 0), true);
    assert.equal(native(false, { type: 'result' }, 1, 0), false);
    assert.equal(native(false, { type: 'result' }, 0, 1), false);
    assert.equal(native(true, { type: 'result', is_error: true }, 0, 0), false);
    assert.equal(native(true, { type: 'command_lifecycle', state: 'started' }, 0, 0), false);
    assert.equal(native(true, { type: 'system', subtype: 'session_state_changed', state: 'busy' }, 0, 0), false);
    assert.equal(native(true, { type: 'system', subtype: 'background_tasks_changed' }, 0, 1), false);
    // Native enqueue bypasses queue[] when an iterator is already waiting.
    // This precisely exercises the gap between delivery and handling.
    const NativeStream = vm.runInNewContext('(' + original.slice(original.indexOf('class xz{'), original.indexOf('function mu1(')) + ')');
    const f = fixture(), stream = new NativeStream();
    stream[Symbol.asyncIterator](); stream.next();
    f.comm.fromClientStream = stream;
    assert.equal(f.read().state, 'idle');
    stream.enqueue({ type: 'io_message' });
    assert.equal(stream.queue.length, 0);
    assert.equal(f.read().state, 'busy');
    stream.next();
    assert.equal(f.read().state, 'idle');
  });

test('pinned native fromClient and stream retain the original message across a held admission',
  { skip: !source && 'Pass EDITORLM_CLAUDE_TEST_BUNDLE to check the reviewed cached distribution' }, async () => {
    const original = fs.readFileSync(source, 'utf8');
    assert.equal(createHash('sha256').update(original).digest('hex'), adapter.originalHash);
    const start = original.indexOf('async fromClient($)'), end = original.indexOf('async readFromClient()', start);
    const fromClient = vm.runInNewContext('({' + original.slice(start, end) + '}).fromClient');
    const NativeStream = vm.runInNewContext('(' + original.slice(original.indexOf('class xz{'), original.indexOf('function mu1(')) + ')');
    const f = fixture('linux', { fromClient }), stream = new NativeStream();
    stream[Symbol.asyncIterator](); const consumed = stream.next();
    f.comm.fromClientStream = stream;
    assert.equal(f.hold('prepare').remainingMs, 15000);
    const message = { type: 'io_message', private: 'opaque original payload' };
    const admission = f.comm.fromClient(message);
    await Promise.resolve();
    assert.equal(typeof stream.readResolve, 'function', 'No delivery while the admission is held');
    assert.equal(f.hold('status').state, 'busy');
    f.hold('cancel'); await admission;
    assert.equal((await consumed).value, message);
    assert.equal(stream.queue.length, 0);
  });

// Parse the actual pinned method, including all of its native branches. The
// synthetic receiver substitutes transport only; it never loads the extension.
function nativeMethod(text, name, prefix, globals = {}) {
  const ts = require('typescript');
  const file = ts.createSourceFile('native.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const found = [];
  const visit = node => {
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === name) {
      const method = node.getText(file);
      if (!prefix || method.startsWith(prefix)) found.push(method);
    }
    ts.forEachChild(node, visit);
  };
  visit(file); assert.equal(found.length, 1, 'One reviewed native method');
  return vm.runInNewContext('({' + found[0] + '}).' + name, { Map, Set, Error, ...globals });
}

test('native Claude input refuses new work before queue or done, while funded and grace inputs retain native behavior',
  { skip: !source }, () => {
    const patched = adapter.patch(fs.readFileSync(source, 'utf8'));
    const transport = nativeMethod(patched, 'transportMessage', 'transportMessage($,J,Q,X)');
    const sent = [], f = fixture('linux', { send: value => sent.push(value) });
    f.channel.in.done = () => { throw Error('Must not end the existing input stream'); };
    const denied = { type: 'user', uuid: 'denied' };
    Object.defineProperty(denied, 'message', { get() { throw Error('Rejected content was read'); } });
    for (const value of [{ state: 'unknown' }, { state: 'draining', reason: 'funding_denied' },
      { state: 'draining', reason: 'account_service_unavailable' }]) {
      f.funding(value); transport.call(f.comm, 'private-channel', denied, true, false);
      assert.equal(f.channel.in.queue.length, 0); assert.equal(f.channel.outstandingSendUuids.length, 0);
      assert.equal(f.channel.editorlmSettled, true); assert.equal(f.channel.query.runEnded, true);
      assert.equal(sent.at(-1).message.type, 'editorlm_input_denied');
      assert.equal(sent.at(-1).message.idle, true);
    }
    assert.match(sent.at(-1).message.error, /cannot confirm/);
    for (const state of ['funded', 'grace']) {
      const input = { type: 'user', uuid: state, message: { content: 'synthetic' } };
      f.funding({ state }); transport.call(f.comm, 'private-channel', input, false, false);
      assert.equal(f.channel.in.queue.at(-1), input);
      assert.equal(f.channel.outstandingSendUuids.at(-1), state);
      assert.equal(f.channel.editorlmSettled, false);
    }
    f.funding({ state: 'unknown' }); transport.call(f.comm, 'private-channel', denied, false, false);
    assert.equal(sent.at(-1).message.idle, false, 'Existing uncompleted input is not declared idle');
  });

test('native request errors deny side work and unknown methods but retain status and existing approval responses',
  { skip: !source }, async () => {
    const patched = adapter.patch(fs.readFileSync(source, 'utf8'));
    const processRequest = nativeMethod(patched, 'processRequest', 'async processRequest($,J){let editorlmFundingResult=');
    const handleRequest = nativeMethod(patched, 'handleRequest', 'async handleRequest($)',
      { AbortController, cX: class {}, PV: class {}, EX: class {} });
    const sent = [], auth = { synthetic: true };
    const f = fixture('linux', { send: value => sent.push(value), processRequest,
      logger: { log() {}, error() {} }, getAuthStatus: () => auth });
    f.funding({ state: 'unknown' });
    for (const type of ['side_question', 'generate_session_title', 'toggle_remote_control', 'run_in_background', 'future_work']) {
      await handleRequest.call(f.comm, { type: 'request', requestId: type, request: { type } });
      assert.equal(sent.at(-1).response.type, 'error');
      assert.equal(f.comm.abortControllers.size, 0);
    }
    const check = await processRequest.call(f.comm, { request: { type: 'editorlm_funding_check' } });
    assert.equal(check.allowed, false);
    await handleRequest.call(f.comm, { requestId: 'status', request: { type: 'get_auth_status' } });
    assert.notEqual(sent.at(-1).response.type, 'error');
    const read = nativeMethod(patched, 'readFromClient', 'async readFromClient()');
    let approved;
    f.comm.outstandingRequests.set('approval', { resolve: value => { approved = value; }, reject() { throw Error('Unexpected denial'); } });
    const response = { type: 'response', requestId: 'approval', response: { type: 'permission', allowed: true } };
    f.comm.fromClientStream = { async *[Symbol.asyncIterator]() { yield response; } };
    await read.call(f.comm);
    assert.equal(approved, response.response);
  });

test('a failed funding reader and incomplete native activity never admit input or declare existing work finished', () => {
  for (const mutate of [
    f => { f.channel.query = undefined; },
    f => { f.comm.abortControllers.set('existing', {}); },
    f => { f.comm.outstandingRequests.set('approval', {}); },
    f => { f.channel.query.pendingMcpResponses.set('tool', {}); },
    f => { f.channel.in.readResolve = undefined; },
    f => { f.channel.remoteControlState.status = 'connected'; },
    f => { f.channel.editorlmAllBackgroundTasks = 1; },
  ]) {
    const sent = [], f = fixture('linux', { send: value => sent.push(value) });
    mutate(f);
    const gate = fundingAdapter.createGate(f.comm, () => { throw Error('Unavailable protected metadata'); });
    assert.equal(gate.input('private-channel', { type: 'user', uuid: 'denied' }), false);
    assert.equal(sent[0].message.idle, false);
  }
});

test('funding denial closes only an unopened native launch and cannot close an existing channel',
  { skip: !source }, async () => {
    const patched = adapter.patch(fs.readFileSync(source, 'utf8'));
    const launch = nativeMethod(patched, 'launchClaude', 'async launchClaude($,J,Q,X,Y,W=', { performance });
    const sent = [], f = fixture('linux', { send: value => sent.push(value), logger: { log() {}, error() {} } });
    f.funding({ state: 'unknown' });
    await launch.call(f.comm, 'new');
    assert.equal(sent.length, 1); assert.equal(sent[0].type, 'close_channel'); assert.equal(sent[0].channelId, 'new');
    await launch.call(f.comm, 'private-channel');
    assert.equal(sent.length, 1); assert.equal(f.comm.channels.size, 1);
  });

const webviewSource = process.env.EDITORLM_CLAUDE_TEST_WEBVIEW;
test('pinned native composer preflight preserves unsent input and the paired webview rejects tampering',
  { skip: !webviewSource }, async () => {
    const original = fs.readFileSync(webviewSource, 'utf8'), patched = fundingAdapter.patch(original);
    new vm.Script(patched);
    assert.equal(fundingAdapter.strip(patched), original);
    assert.equal(fundingAdapter.patch(patched), patched);
    assert.throws(() => fundingAdapter.patch(original + ' '), /Unknown pinned/);
    const send = nativeMethod(patched, 'send', 'async send($,J,Z,X,Y)');
    let requests = 0;
    const state = { error: { value: undefined }, claudeChannelId: 'running',
      async getConnection() { return { async sendRequest(value, channel) {
        requests++; assert.equal(value.type, 'editorlm_funding_check'); assert.equal(channel, 'running');
        return { type: 'editorlm_funding_response', allowed: false, error: 'Funding unavailable' };
      } }; } };
    const session = new Proxy(state, { get(target, key) {
      assert.ok(Object.hasOwn(target, key), 'No composer, prompt, selection or turn mutation before admission: ' + String(key));
      return target[key];
    } });
    await assert.rejects(send.call(session, 'Keep this text', ['Keep attachment'], true, { kind: 'human' }), /Funding unavailable/);
    assert.equal(requests, 1); assert.equal(state.error.value, 'Funding unavailable');
  });

test('native raced-send refusal preserves queued text and does not end an existing turn',
  { skip: !webviewSource }, () => {
    const patched = fundingAdapter.patch(fs.readFileSync(webviewSource, 'utf8'));
    const incoming = nativeMethod(patched, 'processIncomingMessage', 'processIncomingMessage($)');
    const release = nativeMethod(patched, 'releaseHeldPrompts', 'releaseHeldPrompts($)');
    const append = nativeMethod(patched, 'appendPickedUp', 'appendPickedUp($,J)');
    const endTurn = nativeMethod(patched, 'endTurn', 'endTurn()');
    const text = { uuid: 'denied', content: 'Keep refused queued input' };
    const s = { messages: { value: [] }, heldPrompts: { value: [{ uuid: 'denied', message: text }] },
      unacknowledgedSendUuids: new Set(['denied', 'running']), slashSendUuids: new Set(['denied']),
      error: { value: undefined }, busy: { value: true }, localTurnStarted: true, turnStarting: true,
      turnHadReplyFrame: true, turnHadToolRound: true, replayInsertIndex: 0,
      releaseHeldPrompts: release, appendPickedUp: append, endTurn };
    incoming.call(s, { type: 'editorlm_input_denied', uuid: 'denied', error: 'Check account', idle: false });
    assert.equal(s.messages.value[0], text); assert.equal(s.heldPrompts.value.length, 0);
    assert.equal(s.busy.value, true); assert.equal(s.turnHadReplyFrame, true);
    assert.deepEqual([...s.unacknowledgedSendUuids], ['running']);
    // Even an idle hint cannot end another still unacknowledged user send.
    incoming.call(s, { type: 'editorlm_input_denied', uuid: 'denied', idle: true });
    assert.equal(s.busy.value, true);
    s.unacknowledgedSendUuids.clear();
    incoming.call(s, { type: 'editorlm_input_denied', uuid: 'denied', error: 'Check account', idle: true });
    assert.equal(s.busy.value, false); assert.equal(s.messages.value.length, 1);
  });
