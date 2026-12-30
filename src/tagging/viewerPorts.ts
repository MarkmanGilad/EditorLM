import type * as vscode from "vscode";

export const viewerChannel = "editorlm-reading-tags/v1";
export interface ReadingPort {
  readonly uri: vscode.Uri;
  readonly visible: boolean;
  readonly active: boolean;
  reveal(): void;
  send(packet: object): Thenable<boolean>;
  onMessage(listener: (packet: any) => void): vscode.Disposable;
  onVisible(listener: () => void): vscode.Disposable;
  onClose(listener: () => void): vscode.Disposable;
}

export interface WordReadingApi {
  readonly protocol: typeof viewerChannel;
  connect(listener: (view: ReadingPort) => void): vscode.Disposable;
}

const pdfPorts = new Set<ReadingPort>();
let connectPdf: ((port: ReadingPort) => void) | undefined;

export function onPdfView(listener: (port: ReadingPort) => void) {
  connectPdf = listener;
  pdfPorts.forEach(listener);
  return { dispose() { if (connectPdf === listener) connectPdf = undefined; } };
}

export function trackPdfView(uri: vscode.Uri, panel: vscode.WebviewPanel) {
  if (!["file", "vscode-remote"].includes(uri.scheme)) return;
  const port: ReadingPort = {
    uri: uri.with({ query: "", fragment: "" }),
    get active() { return panel.active; },
    get visible() { return panel.visible; },
    reveal: () => panel.reveal(panel.viewColumn),
    send: packet => panel.webview.postMessage({ type: viewerChannel, packet }),
    onMessage: listener => panel.webview.onDidReceiveMessage(message => {
      if (message?.type === viewerChannel) listener(message.packet);
    }),
    onVisible: listener => panel.onDidChangeViewState(listener),
    onClose: listener => panel.onDidDispose(listener),
  };
  pdfPorts.add(port);
  panel.onDidDispose(() => pdfPorts.delete(port));
  connectPdf?.(port);
}
