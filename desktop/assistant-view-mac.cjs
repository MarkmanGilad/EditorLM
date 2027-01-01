'use strict';

// The workbench sends one opaque, per-mount challenge on the wrapper's
// existing private MessagePort. Extension messages never carry this request.
module.exports = function macAssistantViews(base, timeout = 60000) {
  const views = new Map(), waiting = new Map();
  const notify = () => { for (const entry of waiting.values()) entry.check(); };

  function watch(panel, overlay, observe) {
    const id = panel.id;
    const provider = base.host(id);
    if (!provider) return;
    const extension = provider === 'codex' ? 'openai.chatgpt' : 'anthropic.claude-code';
    const view = {provider, resolved:false, current() {
      if (!view.resolved || !panel.isBodyVisible() || panel._webview?.value !== overlay ||
          overlay.providedViewType !== id || overlay.extension?.id?.value?.toLowerCase() !== extension ||
          overlay._webview?.value !== view.wrapper || !view.frame) return;
      return {wrapper:view.wrapper, frame:view.frame};
    }};
    views.set(id, view);
    const handles = [observe(reader => {
      const size = reader.readObservable(overlay.intrinsicContentSize);
      const stamp = size?.editorlmProbe;
      // Only a mount notification can change the current frame. A late
      // response for a replaced frame cannot supersede the new challenge.
      if (size?.editorlmInteractive !== true) {
        view.wrapper = overlay._webview?.value;
        view.frame = typeof stamp === 'string' && /^[a-f0-9]{32}$/.test(stamp) ? stamp : undefined;
      }
      view.reply = size?.editorlmInteractive === true ? stamp : undefined;
      notify();
    }), panel.onDidChangeBodyVisibility(notify), panel.onDispose(dispose), overlay.onDidDispose(dispose)];
    function dispose() {
      for (const handle of handles.splice(0)) handle.dispose();
      if (views.get(id) === view) views.delete(id);
      notify();
    }
    return () => { view.resolved = true; notify(); };
  }

  function wait(provider) {
    if (provider !== 'codex' && provider !== 'claude-code') return Promise.resolve(false);
    if (waiting.has(provider)) return waiting.get(provider).promise;
    const probes = new Map();
    let complete;
    const promise = new Promise(resolve => { complete = resolve; });
    const timer = setTimeout(() => finish(false), timeout);
    function send({wrapper, id}, cancel) {
      // _send addresses the trusted shell. postMessage would forward to
      // the extension iframe, which must never receive this challenge.
      void wrapper._send('editorlm-check-assistant', {id, cancel}).catch(() => {});
    }
    function release(view) {
      const probe = probes.get(view);
      if (probe) { probes.delete(view); send(probe, true); }
    }
    function finish(ready) {
      clearTimeout(timer);
      waiting.delete(provider);
      for (const view of probes.keys()) release(view);
      complete(ready);
    }
    function check() {
      for (const [view, probe] of probes) {
        const current = views.get(probe.viewId) === view && view.current();
        if (current?.wrapper !== probe.wrapper || current.frame !== probe.frame)
          release(view);
      }
      for (const [viewId, view] of views) {
        if (view.provider !== provider) continue;
        const current = view.current();
        if (!current?.wrapper) continue;
        const probe = probes.get(view);
        if (!probe) {
          const nonce = globalThis.crypto.getRandomValues(new Uint8Array(16));
          const id = current.frame + Array.from(nonce, v => v.toString(16).padStart(2, '0')).join('');
          const request = {...current, id, viewId};
          probes.set(view, request);
          send(request, false);
        } else if (view.reply === probe.id) {
          return finish(true);
        }
      }
    }
    waiting.set(provider, {promise, check});
    check();
    return promise;
  }

  // Keep the previous Mac restore order, including multiple selected agents.
  return {...base, watch, wait, restore:(id, selection) => base.restore(id, selection, {})};
};
