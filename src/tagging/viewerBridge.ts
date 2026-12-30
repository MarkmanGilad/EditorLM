import * as vscode from "vscode";
import { onPdfView, viewerChannel, type ReadingPort, type WordReadingApi } from "./viewerPorts.js";
import { ReadingSession, type Destination } from "./readingSession.js";
import type { ViewerHooks, TagViewers } from "./viewerContract.js";

function key(uri: vscode.Uri) {
  const file = uri.with({ query: "", fragment: "" }).toString();
  return process.platform === "win32" && uri.scheme === "file" ? file.toLowerCase() : file;
}

export function registerTagViewers(context: vscode.ExtensionContext, hooks: ViewerHooks,
    locale: () => string = () => vscode.env.language.split("-")[0]): TagViewers {
  let disposed = false, serial = 0;
  let target: (Destination & { key: string; session?: ReadingSession }) | undefined;
  const readers = new Set<ReadingSession>();
  const subscriptions: vscode.Disposable[] = [];
  const trusted = () => !disposed && vscode.workspace.isTrusted;
  const warn = () => {
    if (!disposed) void vscode.window.showWarningMessage(locale() === "he"
      ? "לא ניתן להשלים את הפעולה במציג. אפשר לפתוח את הטקסט לתיוג."
      : "The viewer could not complete this action. You can open the text for tagging.");
  };

  function attach(port: ReadingPort) {
    if (disposed || !/\.(pdf|docx)$/i.test(port.uri.path)) return;
    const file = key(port.uri);
    const session: ReadingSession = new ReadingSession(port, hooks, locale, trusted,
      () => target?.key === file && target.session === session ? target : undefined,
      () => {
        readers.delete(session);
        if (target?.session === session) target.finish(false);
      }, warn);
    readers.add(session);
    if (target?.key === file && !target.session) target.session = session;
  }

  subscriptions.push(onPdfView(attach), vscode.workspace.onDidGrantWorkspaceTrust(() => {
    for (const reader of readers) reader.refresh();
  }));

  let office: vscode.Disposable | undefined;
  const connectWord = async () => {
    const extension = vscode.extensions.getExtension<WordReadingApi>("editorlm.office-open-xml-viewer");
    if (!extension || extension.extensionKind !== context.extension.extensionKind) return;
    const api = extension.isActive ? extension.exports : await extension.activate();
    if (disposed || !api || api.protocol !== viewerChannel || office) return;
    office = api.connect(attach);
    subscriptions.push(office);
  };
  // A previous Office build can still be active until the editor restarts.
  // An unavailable capability must not disable text or PDF tagging.
  // Do not activate the large Office extension on every project launch.
  // connect() also attaches any tabs which opened before this listener.
  const watchWord = () => {
    if (disposed || office) return;
    const hasWord = vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
      tab.input instanceof vscode.TabInputCustom && tab.input.viewType === "ooxmlViewer.docxEditor"));
    if (hasWord) void connectWord().catch(() => {});
  };
  subscriptions.push(vscode.extensions.onDidChange(watchWord), vscode.window.tabGroups.onDidChangeTabs(watchWord));
  watchWord();

  return {
    refresh(uri) {
      for (const reader of readers) if (!uri || key(uri) === key(reader.port.uri)) reader.refresh();
    },
    async tagActive() {
      const reader = [...readers].find(r => r.port.active);
      return reader ? reader.tagActive() : false;
    },
    async reveal(uri, id, accepts) {
      target?.finish(false);
      const pdf = /\.pdf$/i.test(uri.path);
      if (!trusted() || !id || !["vscode-remote", "file"].includes(uri.scheme)
          || (!pdf && !/\.docx$/i.test(uri.path))) return false;
      const requestId = ++serial;
      if (!pdf && !office) await connectWord().catch(() => {});
      if (serial !== requestId || !trusted() || (!pdf && !office)) return false;
      const clean = uri.with({ query: "", fragment: "" });
      const file = key(clean);
      const matches = [...readers].filter(s => key(s.port.uri) === file);
      const reader = matches.find(s => s.port.active) ?? matches.find(s => s.port.visible) ?? matches[0];
      return new Promise<boolean>(resolve => {
        let timer: NodeJS.Timeout;
        const request = target = { id, key: file, serial: requestId, session: reader, accepts,
          finish(ok: boolean) {
            if (target !== request) return;
            target = undefined;
            clearTimeout(timer);
            resolve(ok);
          } };
        timer = setTimeout(() => request.finish(false), 15000);
        if (reader) {
          try { reader.port.reveal(); reader.navigate(); } catch { request.finish(false); }
        } else {
          // Explicit internal, read-only viewer. Never invoke the user's external-office preference.
          void Promise.resolve(vscode.commands.executeCommand("vscode.openWith", clean,
            pdf ? "editorlm.pdfView" : "ooxmlViewer.docxEditor", { preview: false }))
            .catch(() => request.finish(false));
        }
      });
    },
    dispose() {
      disposed = true;
      target?.finish(false);
      for (const reader of readers) reader.dispose();
      readers.clear();
      for (const item of subscriptions.splice(0)) item.dispose();
    },
  };
}
