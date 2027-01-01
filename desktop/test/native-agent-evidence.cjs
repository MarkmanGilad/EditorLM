'use strict';
// Disposable native CI only. The renderer returns anonymous geometry and a
// closed set of states. No input, user content, account or frame URL is logged.
const assert = require('node:assert/strict');
const {inspectLayer} = require('./windows-update-lab-readiness.cjs');
const providers = ['Codex', 'Claude Code', 'Copilot'];
const schema = 'editorlm.qa.native-agent-presence.v2';

function codexWrapper(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'vscode-webview:' && url.pathname.endsWith('/index.html') &&
      url.searchParams.get('extensionId')?.toLowerCase() === 'openai.chatgpt' && !!url.searchParams.get('id');
  } catch { return false; }
}

// Only this workbench may supply a matching visible outer frame. Chromium
// exposes a webview as an iframe target or in the workbench frame tree.
async function observedControl(work, targets, command) {
  const frames = new Map();
  for (const target of targets) {
    if (target.type === 'iframe' && target.webSocketDebuggerUrl && codexWrapper(target.url))
      frames.set(target.url, {target});
  }
  const tree = await command(work, 'Page.getFrameTree');
  function visit(branch) {
    const {url, id} = branch.frame;
    if (id && codexWrapper(url) && !frames.has(url)) frames.set(url, {target:work, frameId:id});
    for (const child of branch.childFrames || []) visit(child);
  }
  visit(tree);
  const inspect = (target, frameId, url, point) => command(target, 'Runtime.evaluate', {
    returnByValue:true,
    expression:'(' + inspectLayer.toString() + ')(document,' + JSON.stringify(url) + ',' +
      JSON.stringify(point) + ',"native-agent-probe")'
  }, frameId);
  for (const [url, {target, frameId}] of frames) {
    const hit = await inspect(target, frameId, url, null);
    if (!['login','composer','recovery'].includes(hit?.kind) || !Number.isFinite(hit.x) || !Number.isFinite(hit.y)) continue;
    const outer = await inspect(work, undefined, url, {x:hit.x, y:hit.y});
    if (Number.isFinite(outer?.width) && outer.width > 0 && Number.isFinite(outer.height) && outer.height > 0)
      return hit.kind === "recovery" ? {recovery:true} : {kind:hit.kind};
  }
  return null;
}

function elapsed(ms) {
  assert.ok(Number.isSafeInteger(ms) && ms >= 0, 'Expected an elapsed time in ms');
  return ms;
}

function launchMeasurements(start, probe, observedAt, observation) {
  assert.ok(['login','composer'].includes(observation?.kind) && !observation.recovery, 'Codex view is not usable');
  const probeMs = elapsed(probe.started - start);
  const observedMs = elapsed(observedAt - start);
  const requestedMs = probeMs + elapsed(probe.codexRequestMs);
  const openedMs = probeMs + elapsed(probe.codexOpenedMs);
  assert.ok(requestedMs <= openedMs && openedMs <= observedMs, 'Invalid panel sequence');
  const registration = {}, activation = {};
  for (const name of providers) {
    registration[name] = probeMs + elapsed(probe.registrationMs[name]);
    activation[name] = probeMs + elapsed(probe.activationMs[name]);
    assert.ok(registration[name] <= activation[name] && activation[name] <= requestedMs, 'Invalid activation sequence');
  }
  return {secondLaunchToProbeMs:probeMs, secondLaunchToRegistrationMs:registration,
    secondLaunchToActivationMs:activation, secondLaunchToCodexRequestMs:requestedMs,
    secondLaunchToCodexOpenedMs:openedMs, secondLaunchToCodexControlMs:observedMs,
    secondCodexControl:observation.kind, timingSchema:schema};
}

// Old receipts recorded provider activation only. Accept them as historical
// data, but never treat their last timestamp as a measured, usable chat.
function readTimings(row) {
  const probeMs = elapsed(row.secondLaunchToProbeMs);
  for (const name of providers) assert.ok(elapsed(row.secondLaunchToActivationMs[name]) >= probeMs);
  if (!('timingSchema' in row)) {
    for (const key of ['secondLaunchToRegistrationMs','secondLaunchToCodexRequestMs',
      'secondLaunchToCodexOpenedMs','secondLaunchToCodexControlMs','secondCodexControl']) assert.ok(!(key in row));
    return {codexControl:'not-measured'};
  }
  assert.equal(row.timingSchema, schema);
  assert.ok(['login','composer'].includes(row.secondCodexControl));
  const ms = elapsed(row.secondLaunchToCodexControlMs);
  const request = elapsed(row.secondLaunchToCodexRequestMs), opened = elapsed(row.secondLaunchToCodexOpenedMs);
  assert.ok(request <= opened && opened <= ms);
  for (const name of providers) {
    const registered = elapsed(row.secondLaunchToRegistrationMs[name]);
    const activated = row.secondLaunchToActivationMs[name];
    assert.ok(probeMs <= registered && registered <= activated && activated <= request);
  }
  return {codexControl:row.secondCodexControl, observedMs:ms};
}

module.exports = {codexWrapper, observedControl, launchMeasurements, readTimings};
