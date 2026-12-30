'use strict';

// The Word extension and the EditorLM extension run in the same extension host.
// Expose a session-scoped port, not the webview, its HTML or its selection stream.
const protocol = 'editorlm-reading-tags/v1';
const views = new Set();
let attach;

function trackWord(uri, view) {
  if (view.fileType !== 'docx' || !['file', 'vscode-remote'].includes(uri.scheme)) return;
  const { panel } = view;
  const port = Object.freeze({
    uri: uri.query || uri.fragment ? uri.with({ query: '', fragment: '' }) : uri,
    get active() { return panel.active; },
    get visible() { return panel.visible; },
    reveal: () => panel.reveal(panel.viewColumn),
    send: packet => panel.webview.postMessage({ type: protocol, selectionSession: view.selectionSession, packet }),
    onMessage: listener => panel.webview.onDidReceiveMessage(message => {
      if (message?.type === protocol && message.selectionSession === view.selectionSession) listener(message.packet);
    }),
    onVisible: listener => panel.onDidChangeViewState(listener),
    onClose: listener => panel.onDidDispose(listener),
  });
  views.add(port);
  panel.onDidDispose(() => views.delete(port));
  attach?.(port);
}

const wordReadingApi = Object.freeze({
  protocol,
  connect(listener) {
    if (typeof listener !== 'function' || attach) throw new Error('An EditorLM reader is already connected.');
    attach = listener;
    views.forEach(listener);
    return { dispose() { if (attach === listener) attach = undefined; } };
  },
});

module.exports = { trackWord, wordReadingApi };
