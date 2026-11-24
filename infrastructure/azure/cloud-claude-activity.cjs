'use strict';

// Metadata and bounded request admission for the isolated credit image. This
// is evidence for the root guard, never permission to stop a process on its own.
const crypto = require('node:crypto');
const login = require('./cloud-claude-login.cjs');
const { createReader } = require('./cloud-funding-admission.cjs');
const { createGate } = require('./cloud-claude-funding.cjs');
const originalHash = 'f45e0797b9d683af3c066e9f86e6342a1be2b5b83c434908798c172e18ba31b7';
const currentHash = '12db3415ac3fcc4d27892299b8d1f0b4e34773fbd0ffc25997d947239935fc56';
const command = '_editorlm.cloudIdle.claude';

// Metadata-only startup proof. Any activity not explicitly reviewed ends the
// no-input shortcut permanently; subsequent idle needs a settled native turn.
function freshEvent(previous, type, subtype, state, tasks) {
  return previous === true && type === 'system' && (
    ['init', 'commands_changed', 'session_title_changed'].includes(subtype)
    || subtype === 'session_state_changed' && state === 'idle'
    || subtype === 'background_tasks_changed' && tasks === 0);
}

// Kept self-contained so the exact tested implementation can be embedded in
// the pinned extension without loading another runtime or reading chat files.
function install(vscode, context, manager, createFundingReader, createFundingGate) {
  const readFunding = createFundingReader();
  // Bound only the reviewed request-entry methods. This lease is not a root
  // process exemption: the independent inventory/freeze proof is still needed.
  const entries = ['fromClient', 'launchClaude', 'runLogin'];
  // Closed comms must remain collectible; this adapter must not retain their
  // native session objects merely to restore a wrapper on extension shutdown.
  const originals = new WeakMap();
  const retired = new Set();
  let held = null, inFlight = 0, waiting = 0, disposed = false;
  const streams = new WeakMap();
  const openFence = id => {
    const fs = require('node:fs'), path = '/run/editorlm-idle-fences/' + id + '-' + process.pid + '-claude.fifo';
    for (const parent of ['/run', '/run/editorlm-idle-fences']) {
      const info = fs.lstatSync(parent);
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== 0 || info.mode & 0o022) throw Error('claude_idle_fence_invalid');
    }
    const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
    try {
      const info = fs.fstatSync(fd), named = fs.lstatSync(path);
      if (!info.isFIFO() || info.uid !== 0 || info.gid !== process.getgid() || (info.mode & 0o777) !== 0o620
        || info.nlink !== 1 || !named.isFIFO() || named.dev !== info.dev || named.ino !== info.ino) throw Error('claude_idle_fence_invalid');
    } catch (error) { fs.closeSync(fd); throw error; }
    let closed = false, broken = false;
    return { get healthy() { return !closed && !broken; },
      veto() {
        if (closed) return;
        try { if (fs.writeSync(fd, new Uint8Array([1])) !== 1) throw Error('short_fence_write'); }
        catch (error) {
          // A full pipe already contains a veto. Every other failure closes
          // our writer: root observes EOF and rejects the prepared lease.
          if (error?.code !== 'EAGAIN' && error?.code !== 'EWOULDBLOCK') { broken = true; this.close(); }
        }
      },
      close() { if (!closed) { closed = true; try { fs.closeSync(fd); } catch {} } },
    };
  };
  const veto = () => { if (held) held.fence.veto(); };
  const instrumentStream = stream => {
    if (!stream || typeof stream.enqueue !== 'function') return false;
    if (streams.has(stream)) return streams.get(stream) === stream.enqueue;
    const original = stream.enqueue;
    const wrapped = function (...args) { veto(); return original.apply(this, args); };
    stream.enqueue = wrapped; streams.set(stream, wrapped);
    return true;
  };
  const now = () => Number(process.hrtime.bigint() / 1000000n);
  const release = id => {
    if (!held || held.id !== id) return;
    const previous = held; held = null;
    previous.fence.close();
    if (retired.size < 4096) retired.add(id);
    clearTimeout(previous.timer); previous.resolve();
  };
  const current = () => {
    if (held && now() >= held.expires) release(held.id);
    return held;
  };
  const instrument = comm => {
    if (!comm || typeof comm !== 'object') return;
    if (originals.has(comm)) return;
    if (comms.size >= 256 && !comms.has(comm)) return;
    const methods = new Map();
    const funding = createFundingGate(comm, readFunding);
    methods.set('editorlmFunding', { original: comm.editorlmFunding, wrapped: funding, own: Object.hasOwn(comm, 'editorlmFunding') });
    comm.editorlmFunding = funding;
    for (const name of entries) {
      const original = comm[name];
      if (typeof original !== 'function') continue;
      const wrapped = async function (...args) {
        const lease = current();
        if (lease) {
          lease.fence.veto();
          waiting++;
          try { await lease.promise; } finally { waiting--; }
        }
        // Keep the original receiver, result/error and exactly one invocation.
        // Pending calls are never discarded when cancellation or expiry wins.
        inFlight++;
        try { return await original.apply(this, args); }
        finally { inFlight--; }
      };
      methods.set(name, { original, wrapped, own: Object.hasOwn(comm, name) });
      comm[name] = wrapped;
    }
    originals.set(comm, methods);
  };
  const comms = manager.allComms, originalAdd = comms?.add, ownAdd = comms && Object.hasOwn(comms, 'add');
  const wrappedAdd = function (comm) { veto(); instrument(comm); return originalAdd.call(this, comm); };
  if (comms instanceof Set && comms.size <= 256) {
    for (const comm of comms) instrument(comm);
    comms.add = wrappedAdd;
  }
  const bounded = value => value instanceof Map && value.size <= 256;
  const empty = value => bounded(value) && value.size === 0;
  const streamState = stream => {
    if (!stream || !Array.isArray(stream.queue) || typeof stream.isDone !== 'boolean'
      || typeof stream.started !== 'boolean') return 'unknown';
    if (stream.isDone || stream.hasError) return 'unknown';
    // enqueue() can hand a message directly to a waiting iterator, leaving an
    // empty array before the consumer runs. A waiting readResolve is necessary
    // too; examining queue.length alone would miss that in-flight message.
    return stream.started && stream.queue.length === 0 && typeof stream.readResolve === 'function' ? 'idle' : 'busy';
  };
  const snapshot = request => {
    const nonce = request && typeof request.nonce === 'string'
      && /^[a-f0-9-]{36}$/.test(request.nonce) ? request.nonce : null;
    const result = (state, processes = []) => ({ schemaVersion: 1, nonce, state, processes });
    if (!nonce || process.platform !== 'linux' || disposed) return result('unknown');
    current();
    if (held && !held.fence.healthy) return result('unknown');
    if (waiting || inFlight) return result('busy');
    try {
      if (!(manager.allComms instanceof Set) || manager.allComms.size > 256
        || typeof manager.ownLogoutInFlight !== 'boolean') return result('unknown');
      if (manager.ownLogoutInFlight) return result('busy');
      const processes = new Map();
      for (const comm of manager.allComms) {
        if (comm.shutDown !== false || !bounded(comm.channels) || !bounded(comm.claudeProcesses)) return result('unknown');
        if (!instrumentStream(comm.fromClientStream)) return result('unknown');
        const incoming = streamState(comm.fromClientStream);
        if (incoming !== 'idle') return result(incoming);
        for (const name of ['pendingChannels', 'pendingChannelOps', 'abortControllers', 'outstandingRequests', 'designLoginRuns']) {
          if (!bounded(comm[name])) return result('unknown');
          if (!empty(comm[name])) return result('busy');
        }
        if (comm.activeOAuthQuery !== null || comm.pendingLogin !== null) return result('busy');
        const matched = new Set();
        for (const channel of comm.channels.values()) {
          const input = streamState(channel.in), query = channel.query;
          if (!instrumentStream(channel.in) || !instrumentStream(query?.inputStream)) return result('unknown');
          if (input !== 'idle') return result(input);
          if (!query || query.cleanupPerformed !== false || query.initializeHasBeenWritten !== true) return result('unknown');
          const output = streamState(query.inputStream);
          if (output !== 'idle') return result(output);
          for (const name of ['pendingControlResponses', 'cancelControllers', 'pendingMcpResponses']) {
            if (!bounded(query[name])) return result('unknown');
            if (!empty(query[name])) return result('busy');
          }
          if (query.sessionState !== 'idle') return result(query.sessionState === 'busy' || query.sessionState === 'requires_action' ? 'busy' : 'unknown');
          // Native turnComplete means successful completion; errors and a new
          // channel leave it false. Our separate metadata flag uses the same
          // event reducer without classifying an error result as ongoing work.
          // Never modify the native UI/exit behavior or infer idle from age.
          if (typeof channel.turnComplete !== 'boolean' || typeof channel.editorlmSettled !== 'boolean'
            || typeof channel.editorlmFreshLaunch !== 'boolean' || typeof channel.editorlmFreshIdle !== 'boolean'
            || typeof query.resultReceived !== 'boolean' || typeof query.runEnded !== 'boolean'
            || !Number.isSafeInteger(query.editorlmInputsWritten) || query.editorlmInputsWritten < 0
            || !Array.isArray(channel.outstandingSendUuids)
            || !(channel.queuedCommandUuids instanceof Set)
            || !Number.isSafeInteger(channel.runningBackgroundTasks) || channel.runningBackgroundTasks < 0
            || !Number.isSafeInteger(channel.editorlmAllBackgroundTasks) || channel.editorlmAllBackgroundTasks < 0) return result('unknown');
          const completed = channel.editorlmSettled && query.resultReceived && query.runEnded;
          // Only a genuinely new launch with no input ever written can use
          // startup idle. Restored/interrupted sessions need a terminal result.
          const fresh = channel.editorlmFreshLaunch && channel.editorlmFreshIdle && query.editorlmInputsWritten === 0
            && !query.resultReceived && !query.runEnded;
          if (!(completed || fresh) || channel.outstandingSendUuids.length || channel.queuedCommandUuids.size
            || channel.runningBackgroundTasks || channel.editorlmAllBackgroundTasks) return result('busy');
          if (channel.cliViaProcessWrapper !== false || channel.remoteControlState?.status !== 'disconnected') return result('unknown');
          const pid = channel.editorlmPid, start = comm.claudeProcesses.get(pid);
          if (!Number.isSafeInteger(pid) || pid <= 1 || typeof start !== 'string' || !/^[0-9]{1,32}$/.test(start)
            || matched.has(pid) || processes.has(pid)) return result('unknown');
          matched.add(pid);
          processes.set(pid, { pid, start });
        }
        // Processes outliving a channel (or starting before initialization)
        // cannot be attributed to a completed native turn.
        if (matched.size !== comm.claudeProcesses.size) return result('unknown');
      }
      if (processes.size > 256) return result('unknown');
      return result('idle', [...processes.values()].sort((a, b) => a.pid - b.pid));
    } catch { return result('unknown'); }
  };
  context.subscriptions.push(vscode.commands.registerCommand('_editorlm.cloudIdle.claude', snapshot));
  context.subscriptions.push(vscode.commands.registerCommand('_editorlm.cloudIdle.claudeHold', request => {
    if (!request || Object.keys(request).sort().join() !== 'action,holdId,nonce'
      || !['prepare', 'status', 'cancel'].includes(request.action)
      || typeof request.holdId !== 'string' || !/^[a-f0-9]{64}$/.test(request.holdId)
      || typeof request.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(request.nonce)) throw Error('claude_idle_request_invalid');
    if (request.action === 'cancel') {
      if (retired.size < 4096) retired.add(request.holdId);
      release(request.holdId);
    }
    const observed = snapshot(request);
    const intact = manager.allComms === comms && comms?.add === wrappedAdd
      && [...comms].every(comm => entries.every(name => originals.get(comm)?.get(name)?.wrapped === comm[name]));
    if (!intact) observed.state = 'unknown';
    if (request.action === 'prepare' && !current() && observed.state === 'idle'
      && !retired.has(request.holdId) && retired.size < 4096) {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      const id = request.holdId, expires = now() + 15000;
      let fence;
      try { fence = openFence(id); } catch { return { schemaVersion: 1, nonce: request.nonce, state: 'unknown',
        processes: [], holdId: null, remainingMs: 0, fenceReady: false }; }
      held = { id, expires, promise, resolve, fence, timer: setTimeout(() => release(id), 15000) };
      held.timer.unref?.();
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
    if (comms?.add === wrappedAdd) { if (ownAdd) comms.add = originalAdd; else delete comms.add; }
    for (const comm of comms instanceof Set ? comms : []) for (const [name, method] of originals.get(comm) ?? []) {
      if (comm[name] !== method.wrapped) continue;
      if (method.own) comm[name] = method.original; else delete comm[name];
    }
  } });
}

const changes = [
  ['P$1=V,$.subscriptions.push(V)', `P$1=V,(${install.toString()})(P1,$,V,${createReader.toString()},${createGate.toString()}),$.subscriptions.push(V)`],
  ['turnComplete:!1,outstandingSendUuids:L.outstandingSendUuids,runningBackgroundTasks:0,',
    'turnComplete:!1,editorlmSettled:!1,editorlmFreshLaunch:J===void 0&&!z,editorlmFreshIdle:!0,outstandingSendUuids:L.outstandingSendUuids,runningBackgroundTasks:0,editorlmAllBackgroundTasks:0,editorlmPid:0,'],
  ['q1(U1.pid??0),w={apiProvider:', 'q1(U1.pid??0),W1.editorlmPid=U1.pid??0,w={apiProvider:'],
  ['W1.runningBackgroundTasks=kc1(U1);',
    'W1.runningBackgroundTasks=kc1(U1),W1.editorlmAllBackgroundTasks=Array.isArray(U1.tasks)?U1.tasks.length:-1;'],
  ['runEndedResolve;runEnded=!1;resultReceived=!1;runEndCeilingTimer;',
    'runEndedResolve;runEnded=!1;resultReceived=!1;editorlmInputsWritten=0;runEndCeilingTimer;'],
  ['this.runEnded=!1,this.resultReceived=!1,this.clearRunEndCeiling(),await Promise.resolve(this.transport.write(',
    'this.runEnded=!1,this.resultReceived=!1,this.editorlmInputsWritten++,this.clearRunEndCeiling(),await Promise.resolve(this.transport.write('],
  ['if(W)W.turnComplete=!1;', 'if(W)W.turnComplete=!1,W.editorlmSettled=!1;'],
  ['W1.turnComplete=Sc1(W1.turnComplete,U1,W1.outstandingSendUuids.length+W1.queuedCommandUuids.size,W1.runningBackgroundTasks),',
    `W1.turnComplete=Sc1(W1.turnComplete,U1,W1.outstandingSendUuids.length+W1.queuedCommandUuids.size,W1.runningBackgroundTasks),W1.editorlmSettled=Sc1(W1.editorlmSettled,{type:U1.type,subtype:U1.subtype,state:U1.state},W1.outstandingSendUuids.length+W1.queuedCommandUuids.size,W1.editorlmAllBackgroundTasks),W1.editorlmFreshIdle=(${freshEvent.toString()})(W1.editorlmFreshIdle,U1.type,U1.subtype,U1.state,W1.editorlmAllBackgroundTasks),`],
  ['async launchClaude($,J,Q,X,Y,W=!1,z=!1,G=!1,K=!1){let V=',
    'async launchClaude($,J,Q,X,Y,W=!1,z=!1,G=!1,K=!1){if(!this.editorlmFunding.launch($))return;let V='],
  ['transportMessage($,J,Q,X){let Y=',
    'transportMessage($,J,Q,X){if(!this.editorlmFunding.input($,J))return;let Y='],
  ['async processRequest($,J){switch($.request.type){',
    'async processRequest($,J){let editorlmFundingResult=this.editorlmFunding.request($);if(editorlmFundingResult)return editorlmFundingResult;switch($.request.type){'],
];
const wrapped = (after, index) => `/*EDITORLM-CLAUDE-ACTIVITY-${index}*/${after}/*EDITORLM-CLAUDE-ACTIVITY-${index}-END*/`;
// 2.1.294 retains the reviewed task/turn contracts with renamed minified helpers.
const currentChanges = changes.map(pair => pair.map(value => value.replaceAll('kc1(U1)', 'fc1(U1)')
  .replaceAll('Sc1(', 'bc1(').replaceAll(')(P1,$,V,', ')(w1,$,V,')));
const latestHash = '9dead0c8f6970cb4120bd002ee1eb2b10d025677941e4fc19c7162c67f3f25fa';
// Claude 2.1.331 keeps the reviewed channel/query contracts, but its minified
// names and the activation site have changed. Only this exact Linux bundle is accepted.
const latestChanges = [
  ['BF=u,e.subscriptions.push(u)',
    `BF=u,(${install.toString()})(ve,e,u,${createReader.toString()},${createGate.toString()}),e.subscriptions.push(u)`],
  ['turnComplete:!1,atRest:!se&&O.outstandingSendUuids.length===0,',
    'turnComplete:!1,editorlmSettled:!1,editorlmFreshLaunch:t===void 0&&!se,editorlmFreshIdle:!0,editorlmAllBackgroundTasks:0,editorlmPid:0,atRest:!se&&O.outstandingSendUuids.length===0,'],
  ['Nt(Y.pid??0),Ae.engineSurface?.noteCapabilities(Y.capabilities)',
    'Nt(Y.pid??0),Ae.editorlmPid=Y.pid??0,Ae.engineSurface?.noteCapabilities(Y.capabilities)'],
  ['Ae.runningBackgroundTasks=m$e(Y);',
    'Ae.runningBackgroundTasks=m$e(Y),Ae.editorlmAllBackgroundTasks=Array.isArray(Y.tasks)?Y.tasks.length:-1;'],
  ['runEndedResolve;runEnded=!1;resultReceived=!1;startupMark;',
    'runEndedResolve;runEnded=!1;resultReceived=!1;editorlmInputsWritten=0;startupMark;'],
  ['writeStreamMessage(e){return this.runEnded=!1,this.resultReceived=!1,this.clearRunEndCeiling(),this.transport.write(e)}',
    'writeStreamMessage(e){return this.runEnded=!1,this.resultReceived=!1,this.editorlmInputsWritten++,this.clearRunEndCeiling(),this.transport.write(e)}'],
  ['if(s)s.turnComplete=!1,s.atRest=!1;',
    'if(s)s.turnComplete=!1,s.atRest=!1,s.editorlmSettled=!1;'],
  ['Ae.turnComplete=Bq(Ae.turnComplete,Y,Ae.outstandingSendUuids.length+Ae.queuedCommandUuids.size,Ae.runningBackgroundTasks),',
    `Ae.turnComplete=Bq(Ae.turnComplete,Y,Ae.outstandingSendUuids.length+Ae.queuedCommandUuids.size,Ae.runningBackgroundTasks),Ae.editorlmSettled=Bq(Ae.editorlmSettled,{type:Y.type,subtype:Y.subtype,state:Y.state},Ae.outstandingSendUuids.length+Ae.queuedCommandUuids.size,Ae.editorlmAllBackgroundTasks),Ae.editorlmFreshIdle=(${freshEvent.toString()})(Ae.editorlmFreshIdle,Y.type,Y.subtype,Y.state,Ae.editorlmAllBackgroundTasks),`],
  ['async launchClaude(e,t,n,r,o,s=!1,i=!1,a=!1,l=!1,u=!1,c=!1,d){let p=',
    'async launchClaude(e,t,n,r,o,s=!1,i=!1,a=!1,l=!1,u=!1,c=!1,d){if(!this.editorlmFunding.launch(e))return;let p='],
  ['transportMessage(e,t,n,r){let o=',
    'transportMessage(e,t,n,r){if(!this.editorlmFunding.input(e,t))return;let o='],
  ['async processRequest(e,t){switch(e.request.type){',
    'async processRequest(e,t){let editorlmFundingResult=this.editorlmFunding.request(e);if(editorlmFundingResult)return editorlmFundingResult;switch(e.request.type){'],
];
function strip(text) {
  for (const variant of [changes, currentChanges, latestChanges])
    for (const [index, [before, after]] of variant.entries()) text = text.replaceAll(wrapped(after, index), before);
  return text;
}
function patch(text) {
  const input = strip(text);
  // Cooperates with the existing URL-only login adapter without changing its
  // behavior. Reject other versions and any unrecognized edits before writing.
  const pristine = login.strip(input);
  const digest = crypto.createHash('sha256').update(pristine).digest('hex');
  const selected = digest === originalHash ? changes : digest === currentHash ? currentChanges
    : digest === latestHash ? latestChanges : undefined;
  if (!selected || selected.some(([before]) => input.split(before).length !== 2)) {
    throw Error('Unknown pinned Claude activity bundle; no files changed');
  }
  let output = input;
  for (const [index, [before, after]] of selected.entries()) output = output.replace(before, wrapped(after, index));
  return output;
}

module.exports = { install, patch, strip, command, originalHash, currentHash, latestHash, latestChanges };
// Read-only preparer. The image builder owns writing the returned transformed
// asset; never patch an installed extension or the cached source in place.
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--prepare-asset') throw Error('Expected --prepare-asset FILE');
  const fs = require('node:fs'), file = process.argv[3], info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw Error('Invalid Claude asset');
  process.stdout.write(patch(fs.readFileSync(file, 'utf8')));
}
