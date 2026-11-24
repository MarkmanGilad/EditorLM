'use strict';

// These functions are embedded into the two hash-pinned native assets. They
// neither run a provider nor read message contents, files or account secrets.
function createGate(comm, readFunding) {
  const maintenance = new Set(['init', 'get_auth_status', 'get_claude_state',
    'get_status', 'get_usage', 'get_context_usage', 'get_mcp_servers',
    'refresh_remote_control_lock', 'stop_subagent', 'get_task_output',
    'webview_focused', 'get_collapsed_panel_sections', 'update_collapsed_panel_sections',
    'get_session_list_filter', 'update_session_list_filter', 'get_session_groups',
    'update_session_groups', 'update_session_section_collapse_state',
    'accept_diff', 'close_plan_preview', 'remove_plan_comment',
    'get_applied_settings', 'get_output_style',
    'design_login_cancel', 'open_account_usage', 'open_output_panel', 'log_event']);
  const status = () => {
    let value;
    try { value = readFunding(); } catch {}
    const allowed = value?.state === 'funded' || value?.state === 'grace';
    const error = value?.reason === 'account_service_unavailable'
      ? 'EditorLM cannot confirm workspace funding. New work is paused; existing work can finish.'
      : 'This workspace cannot start new work. Check your EditorLM account. Existing work can finish.';
    return { type: 'editorlm_funding_response', allowed, error: allowed ? null : error };
  };
  // This flag is only for the native spinner after a refused send, never root
  // stopping authority. Unknown, pending, remote and active work keep it busy.
  const inputIdle = channelId => {
    try {
    const c = comm.channels.get(channelId), q = c?.query;
    const empty = value => value instanceof Map && value.size === 0;
    const stream = value => value?.started === true && value.isDone === false && !value.hasError
      && Array.isArray(value.queue) && value.queue.length === 0 && typeof value.readResolve === 'function';
    if (!q || comm.pendingChannels.has(channelId) || !empty(comm.pendingChannelOps)
      || !empty(comm.outstandingRequests) || !empty(comm.abortControllers)
      || q.cleanupPerformed !== false || q.initializeHasBeenWritten !== true
      || q.sessionState !== 'idle' || !stream(c.in) || !stream(q.inputStream)
      || !['pendingControlResponses', 'cancelControllers', 'pendingMcpResponses'].every(key => empty(q[key]))
      || c.cliViaProcessWrapper !== false || c.remoteControlState?.status !== 'disconnected'
      || !Array.isArray(c.outstandingSendUuids) || c.outstandingSendUuids.length !== 0
      || !(c.queuedCommandUuids instanceof Set) || c.queuedCommandUuids.size !== 0
      || c.runningBackgroundTasks !== 0 || c.editorlmAllBackgroundTasks !== 0) return false;
    return c.editorlmSettled === true && q.resultReceived === true && q.runEnded === true
      || c.editorlmFreshLaunch === true && c.editorlmFreshIdle === true && q.editorlmInputsWritten === 0
        && q.resultReceived === false && q.runEnded === false;
    } catch { return false; }
  };
  return {
    request(message) {
      if (message?.request?.type === 'editorlm_funding_check') return status();
      if (maintenance.has(message?.request?.type)) return null;
      const checked = status();
      if (!checked.allowed) throw Error(checked.error);
      return null;
    },
    launch(channelId) {
      // Native duplicate launches are no-ops. Never close their active stream.
      if (comm.channels.has(channelId) || comm.pendingChannels.has(channelId)) return true;
      const checked = status();
      if (!checked.allowed) comm.send({ type: 'close_channel', channelId, error: checked.error });
      return checked.allowed;
    },
    input(channelId, message) {
      if (message?.type !== 'user') return true;
      const checked = status();
      if (!checked.allowed) comm.send({ type: 'io_message', channelId, done: false,
        message: { type: 'editorlm_input_denied', uuid: typeof message.uuid === 'string' ? message.uuid : null,
          error: checked.error, idle: inputIdle(channelId) } });
      return checked.allowed;
    },
  };
}

async function preflight(session) {
  const connection = await session.getConnection();
  const answer = await connection.sendRequest({ type: 'editorlm_funding_check' }, session.claudeChannelId);
  if (answer?.type !== 'editorlm_funding_response' || answer.allowed !== true) {
    const message = typeof answer?.error === 'string' ? answer.error : 'EditorLM cannot confirm workspace funding.';
    session.error.value = message;
    throw Error(message);
  }
}

function rejectInput(session, message) {
  if (message?.type !== 'editorlm_input_denied') return false;
  if (typeof message.uuid === 'string') {
    session.unacknowledgedSendUuids.delete(message.uuid);
    session.slashSendUuids.delete(message.uuid);
    // Native release preserves the original user text in the transcript.
    session.releaseHeldPrompts(item => item.uuid === message.uuid);
  }
  session.error.value = typeof message.error === 'string' ? message.error : 'EditorLM cannot start new work.';
  if (message.idle === true && session.unacknowledgedSendUuids.size === 0 && session.heldPrompts.value.length === 0)
    session.endTurn();
  return true;
}

const crypto = require('node:crypto');
const originalHash = '2757a323fa67a644970a6f9deb576543c3f502d993e8ee6c0a1fa658020a784f';
const currentHash = '06a79015d100c4ce4c0e8ec37beb01f301be961702986c13c0aeb324f3813ef2';
const latestHash = 'b043c87aba7f3799127ebe02843b62a3fdebd27dd4d878c38847f80413a891e3';
const changes = [
  ['async send($,J,Z,X,Y){let Q=', `async send($,J,Z,X,Y){await (${preflight.toString()})(this);let Q=`],
  ['processIncomingMessage($){if(this.loadFailed.peek())',
    `processIncomingMessage($){if((${rejectInput.toString()})(this,$))return;if(this.loadFailed.peek())`],
];
const latestChanges = [
  ['async send(e,t,n,o,r){let i=', `async send(e,t,n,o,r){await (${preflight.toString()})(this);let i=`],
  ['processIncomingMessage(e){if(this.loadFailed.peek())',
    `processIncomingMessage(e){if((${rejectInput.toString()})(this,e))return;if(this.loadFailed.peek())`],
];
const wrapped = (after, index) => `/*EDITORLM-CLAUDE-FUNDING-${index}*/${after}/*EDITORLM-CLAUDE-FUNDING-${index}-END*/`;
function strip(text) {
  for (const variant of [changes, latestChanges])
    for (const [index, [before, after]] of variant.entries()) text = text.replaceAll(wrapped(after, index), before);
  return text;
}
function patch(text) {
  const input = strip(text);
  const digest = crypto.createHash('sha256').update(input).digest('hex');
  const selected = digest === latestHash ? latestChanges : [originalHash, currentHash].includes(digest) ? changes : undefined;
  if (!selected || selected.some(([before]) => input.split(before).length !== 2))
    throw Error('Unknown pinned Claude funding webview; no files changed');
  let output = input;
  for (const [index, [before, after]] of selected.entries()) output = output.replace(before, wrapped(after, index));
  return output;
}
module.exports = { createGate, preflight, rejectInput, patch, strip, originalHash, currentHash, latestHash };
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--prepare-asset') throw Error('Expected --prepare-asset FILE');
  const fs = require('node:fs'), file = process.argv[3], info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw Error('Invalid Claude webview');
  process.stdout.write(patch(fs.readFileSync(file, 'utf8')));
}
