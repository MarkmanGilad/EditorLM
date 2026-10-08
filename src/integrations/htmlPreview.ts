import * as vscode from "vscode";

export const editorLmHtmlPreviewType = "editorlm.htmlPreview";
const livePreviewId = "ms-vscode.live-server";
const showPreviewCommand = "livePreview.start.internalPreview.atFile";

/** A native file-opening route only. Microsoft Live Preview owns rendering. */
export function registerHtmlPreview(): vscode.Disposable {
  const cleanup = vscode.window.tabGroups.onDidChangeTabs(event => {
    for (const tab of event.closed) {
      if (tab.input instanceof vscode.TabInputCustom && tab.input.viewType === editorLmHtmlPreviewType
        && tab.group.tabs.length === 0 && vscode.window.tabGroups.all.length > 1) {
        void vscode.window.tabGroups.close(tab.group).then(undefined, () => {});
      }
    }
  });
  const provider = vscode.window.registerCustomEditorProvider(editorLmHtmlPreviewType, {
    openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
      return { uri, dispose() {} };
    },
    async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel, token: vscode.CancellationToken): Promise<void> {
      let disposed = false;
      const subscription = panel.onDidDispose(() => { disposed = true; });
      try {
        if (token.isCancellationRequested || disposed) return;
        const extension = vscode.extensions.getExtension(livePreviewId);
        if (!extension) throw new Error("Microsoft Live Preview is not installed.");
        await extension.activate();
        if (token.isCancellationRequested || disposed) return;
        // Pass the requested file explicitly: a different editor may be active.
        await vscode.commands.executeCommand(showPreviewCommand, document.uri);
      } catch {
        if (!token.isCancellationRequested && !disposed) {
          void vscode.window.showWarningMessage(vscode.l10n.t("HTML preview is unavailable. The file will open in the text editor. Check Microsoft Live Preview."));
          await vscode.commands.executeCommand("vscode.openWith", document.uri, "default", { viewColumn: panel.viewColumn });
        }
      } finally {
        // The existing preview (or native text editor) is the resulting tab.
        // This routing input owns no HTML, source content, server, or file write.
        // Retire it after the native resolve RPC completes. Disposing during
        // resolution makes VS Code reject the open as a disposed webview.
        setTimeout(() => {
          if (!disposed) panel.dispose();
          subscription.dispose();
        }, 100);
      }
    },
  } satisfies vscode.CustomReadonlyEditorProvider, { supportsMultipleEditorsPerDocument: true });
  return vscode.Disposable.from(provider, cleanup);
}
