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
  return {request, pause};
}
module.exports = {selectedAgents, wantsPackage, agentAction, agentAdditions};
