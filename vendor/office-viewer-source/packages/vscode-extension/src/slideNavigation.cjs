'use strict';

// Shared by the maintained Office extension and the pinned desktop adapter.
// A hidden editor can lose its iframe without disposing its WebviewPanel.
const panels = new Map();
const pending = new Map();
let serial = 0;

function keyFor(uri) {
  return process.platform === 'win32' ? uri.fsPath.toLowerCase() : uri.fsPath;
}

function send(view, request) {
  const { panel, selectionSession } = view;
  if (!request || pending.get(request.key) !== request) return;
  // A message sent during reveal may be lost. Keep the request until the
  // actual slide viewer acknowledges it, and retry on its ready event.
  void Promise.resolve(panel.webview.postMessage({
    type: 'editorlm-show-slide', selectionSession, id: request.id,
    slide: request.slide, end: request.end,
  })).catch(error => request.finish(error));
}

function trackPresentation(uri, view) {
  if (uri.scheme !== 'file' || view.fileType !== 'pptx') return;
  const key = keyFor(uri);
  panels.set(key, view);
  const messages = view.panel.webview.onDidReceiveMessage(message => {
    if (panels.get(key) !== view || message?.selectionSession !== view.selectionSession) return;
    const request = pending.get(key);
    if (!request) return;
    if (message.type === 'editorlm-slides-ready') send(view, request);
    if (message.type !== 'editorlm-slide-result' || message.id !== request.id) return;
    if (message.status === 'shown') request.finish();
    else request.finish(new Error(message.status === 'out-of-range'
      ? 'The slide number is outside this presentation.' : 'The requested slide could not be displayed.'));
  });
  view.panel.onDidDispose(() => {
    messages?.dispose();
    if (panels.get(key) !== view) return;
    panels.delete(key);
    pending.get(key)?.finish();
  });
}

function registerSlideNavigation(vscode) {
  return vscode.commands.registerCommand('ooxmlViewer.openSlide', async (uri, slide, end = slide) => {
    if (uri?.scheme !== 'file' || !/\.pptx$/i.test(uri.path) || uri.query || uri.fragment
      || !Number.isSafeInteger(slide) || slide < 1 || !Number.isSafeInteger(end) || end < slide) {
      throw new Error('Invalid presentation or slide range.');
    }
    const key = keyFor(uri);
    const prior = pending.get(key);
    prior?.finish();
    return new Promise((resolve, reject) => {
      const request = {
        key, id: ++serial, slide, end,
        finish(error) {
          if (pending.get(key) !== request) return;
          pending.delete(key);
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        },
      };
      const timer = setTimeout(() => request.finish(new Error('The presentation did not finish opening. Try the link again.')), 60000);
      pending.set(key, request);
      try {
        const view = panels.get(key);
        if (view) {
          view.panel.reveal(view.panel.viewColumn, false);
          send(view, request);
        } else if (!prior) {
          // Record the target before openWith; a small file can finish loading
          // before openWith resolves. A second click shares the same open.
          void Promise.resolve(vscode.commands.executeCommand('vscode.openWith', uri,
            'ooxmlViewer.pptxEditor', { preview: false })).catch(error => pending.get(key)?.finish(error));
        }
      } catch (error) { request.finish(error); }
    });
  });
}

module.exports = { registerSlideNavigation, trackPresentation };
