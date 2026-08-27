import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

export const editorLmPdfViewType = "editorlm.pdfView";

interface PdfViewerConfig {
  url: string;
  docBaseUrl: string;
  defaultZoomValue: string;
  sidebarViewOnLoad: number;
}

class PdfDocument implements vscode.CustomDocument {
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly deleteEmitter = new vscode.EventEmitter<vscode.Uri>();

  readonly onDidChange = this.changeEmitter.event;
  readonly onDidDelete = this.deleteEmitter.event;

  constructor(readonly uri: vscode.Uri) {
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.dirname(uri.fsPath), path.basename(uri.fsPath)),
    );
    this.watcher.onDidChange((changed) => this.changeEmitter.fire(changed));
    this.watcher.onDidCreate((changed) => this.changeEmitter.fire(changed));
    this.watcher.onDidDelete((deleted) => this.deleteEmitter.fire(deleted));
  }

  dispose(): void {
    this.watcher.dispose();
    this.changeEmitter.dispose();
    this.deleteEmitter.dispose();
  }
}

export class EditorLmPdfViewerProvider implements vscode.CustomReadonlyEditorProvider<PdfDocument> {
  private readonly panels = new Map<string, Set<vscode.WebviewPanel>>();
  private readonly viewerHtml: string;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.viewerHtml = readFileSync(
      path.join(context.extensionPath, "resources", "pdf-viewer", "assets", "pdf.js", "web", "viewer.html"),
      "utf8",
    );
  }

  static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      editorLmPdfViewType,
      new EditorLmPdfViewerProvider(context),
      { supportsMultipleEditorsPerDocument: false },
    );
  }

  openCustomDocument(uri: vscode.Uri): PdfDocument {
    return new PdfDocument(uri);
  }

  resolveCustomEditor(document: PdfDocument, panel: vscode.WebviewPanel): void {
    const key = document.uri.toString();
    const documentPanels = this.panels.get(key) ?? new Set<vscode.WebviewPanel>();
    documentPanels.add(panel);
    this.panels.set(key, documentPanels);

    panel.onDidDispose(() => {
      documentPanels.delete(panel);
      if (documentPanels.size === 0) this.panels.delete(key);
    });
    document.onDidChange(() => panel.webview.postMessage({ action: "reload" }));
    document.onDidDelete(() => panel.dispose());

    const documentDirectory = vscode.Uri.file(path.dirname(document.uri.fsPath));
    const viewerRoot = vscode.Uri.joinPath(this.context.extensionUri, "resources", "pdf-viewer");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [documentDirectory, viewerRoot],
    };
    panel.webview.html = this.getHtml(document.uri, panel.webview);
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (!message || typeof message !== "object" || !("open" in message)) return;
      const requested = (message as { open?: unknown }).open;
      if (typeof requested !== "string") return;
      const [resourcePath, fragment = ""] = requested
        .replace(/^https:\/\/file\+\.vscode-resource\.vscode-cdn\.net/, "")
        .split("#", 2);
      if (resourcePath) {
        void vscode.commands.executeCommand(
          "vscode.openWith",
          vscode.Uri.file(decodeURIComponent(resourcePath)).with({ fragment }),
          editorLmPdfViewType,
          { preview: false },
        );
      }
    });
  }

  private getHtml(documentUri: vscode.Uri, webview: vscode.Webview): string {
    const assets = (...segments: string[]) => webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "resources", "pdf-viewer", "assets", ...segments),
    );
    const configuration = vscode.workspace.getConfiguration("editorlm", documentUri);
    const config: PdfViewerConfig = {
      url: webview.asWebviewUri(documentUri).toString(),
      docBaseUrl: webview.asWebviewUri(documentUri).toString(),
      defaultZoomValue: configuration.get("pdfDefaultZoomValue", "auto"),
      sidebarViewOnLoad: configuration.get("pdfSidebarViewOnLoad", 0),
    };
    const encodedConfig = JSON.stringify(config)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    return this.viewerHtml
      .replace('<link rel="resource" type="application/l10n" href="locale/locale.json">', "")
      .replace('<script src="../build/pdf.mjs" type="module"></script>', "")
      .replace('<script src="viewer.mjs" type="module"></script>', "")
      .replace('<link rel="stylesheet" href="viewer.css">', "")
      .replace("<title>PDF.js viewer</title>", `
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${webview.cspSource}; script-src 'unsafe-inline' ${webview.cspSource}; worker-src blob: ${webview.cspSource}; style-src 'unsafe-inline' ${webview.cspSource}; img-src * ${webview.cspSource} data:;">
<meta id="pdf-view-config" data-config="${encodedConfig}">
<title>PDF.js viewer</title>
<link rel="stylesheet" href="${assets("pdf.js", "web", "viewer.css")}">
<link rel="stylesheet" href="${assets("main.css")}">
<script src="${assets("pdf.js", "build", "pdf.mjs")}" type="module"></script>
<script src="${assets("main.mjs")}" type="module"></script>
<link rel="resource" type="application/l10n" href="${assets("pdf.js", "web", "locale", "locale.json")}">`)
      .trim();
  }
}
