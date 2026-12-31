'use strict';

// Only the three bundled, hash-pinned choices can be requested. Settings
// never pass a package path, URL, version or credentials to the launcher.
const providers = Object.freeze({
  'codex': 'openai.chatgpt',
  'claude-code': 'anthropic.claude-code',
  'github-copilot': 'github.copilot-chat',
});
const known = Object.values(providers);
function selectedAgents(value) {
  if (typeof value !== 'string' || value.length > known.join(',').length) return;
  const ids = value.split(',');
  if (new Set(ids).size === ids.length && ids.every(id => known.includes(id))) return ids;
}
function wantsPackage(ids, id) {
  return !ids || ids.includes(id === 'openai.codex-audio' ? providers.codex : id);
}

function agentAction(path) {
  const match = /^\/agent-(add|check)\/([a-z-]+)$/.exec(path);
  if (match && Object.hasOwn(providers, match[2]))
    return {start:match[1] === 'add', id:providers[match[2]]};
}

// A separate, authenticated operation for the next launch. Never infer a
// computer-wide preference from applying or removing a project's providers.
function startupAction(path) {
  if (path === '/agent-startup') return {};
  const match = /^\/agent-startup\/([^/]+)\/([^/]+)$/.exec(path);
  if (!match || (match[1] !== 'legacy' && !selectedAgents(match[1]))) return;
  const ids = selectedAgents(match[2]);
  if (ids) return {expected:match[1], ids};
}

function startupPreferences(profile, allowed, blocked, missingAgents, persist) {
  let saving = false;
  const current = () => profile.agentSelection ?? 'legacy';
  async function request({expected, ids}) {
    if (!allowed()) return;
    if (!ids) return {current:current()};
    if (!Array.isArray(ids) || !selectedAgents(ids.join(','))) return {error:'changed'};
    if (saving || blocked()) return {error:'busy'};
    if (current() !== expected) return {error:'changed'};
    saving = true;
    try {
      const missing = await missingAgents(ids);
      if (!allowed() || blocked() || current() !== expected) return {error:'changed'};
      if (!Array.isArray(missing) || !missing.every(id => ids.includes(id))) return {error:'changed'};
      if (missing.length) return {error:'missing', missing};
      // The successful save takes effect on relaunch. Leave all live windows
      // and settings, provider configuration and consents untouched.
      const prior = profile.agentSelection;
      profile.agentSelection = ids.join(',');
      try { persist(); }
      catch (error) {
        if (prior === undefined) delete profile.agentSelection;
        else profile.agentSelection = prior;
        throw error;
      }
      return {current:current()};
    } finally { saving = false; }
  }
  return {request, busy:() => saving};
}

// A user can apply settings from two windows. Use one writer across all
// requests and reuse an active job for the same provider. Polls never retry.
function agentAdditions(allowed, install, remember, failed, checkCopilot) {
  const jobs = new Map();
  let tail = Promise.resolve();
  function request(path) {
    const action = agentAction(path);
    if (!action || !allowed()) return;
    const {id, start} = action;
    let job = jobs.get(id);
    // Another window can have an older selection. Share an active writer,
    // but recheck installed files on a new request after that writer finished.
    if (start && (!job || job.stage === 'failed' || job.stage === 'ready')) {
      const controller = new AbortController();
      const entry = {stage:'waiting', controller};
      jobs.set(id, entry);
      job = entry;
      const ensureAllowed = () => {
        controller.signal.throwIfAborted();
        if (!allowed()) throw Error('agent_session_changed');
      };
      tail = tail.then(async () => {
        ensureAllowed();
        entry.stage = 'installing';
        // Copilot is part of the editor. Never go to the marketplace
        // to replace a disabled or policy-managed built-in extension.
        if (id === providers['github-copilot']) await checkCopilot();
        else {
          const ids = id === providers.codex ? [id,'openai.codex-audio'] : [id];
          await install(ids, controller.signal, (name, step, received, total) => {
            if (step !== 'ready') entry.progress = {name, step, received, total};
          });
        }
        ensureAllowed();
        remember(id);
        entry.stage = 'ready';
      }).catch(error => {
        entry.stage = 'failed';
        if (!controller.signal.aborted) failed(error?.preparation?.reason);
      });
    }
    if (job) return {stage:job.stage, ...(job.stage === 'installing' && job.progress)};
  }
  function pause() {
    for (const job of jobs.values()) if (job.stage !== 'ready') job.controller.abort();
  }
  return {request, pause, busy:() => [...jobs.values()].some(job => job.stage === 'waiting' || job.stage === 'installing')};
}
module.exports = {selectedAgents, wantsPackage, agentAction, agentAdditions, startupAction, startupPreferences};
