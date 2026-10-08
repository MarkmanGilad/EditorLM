import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { createPdfPrintServer } from "./pdfBrowserPrint";

export const editorLmPdfViewType = "editorlm.pdfView";

interface PdfViewerConfig {
  url: string;
  docBaseUrl: string;
  defaultZoomValue: string;
  sidebarViewOnLoad: number;
  initialPage?: number;
  browserPrint: boolean;
}

interface PendingPageRequest {
  id: number;
  page: number;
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
  private readonly pendingPages = new Map<string, PendingPageRequest[]>();
  private readonly output: vscode.OutputChannel;
  private readonly viewerHtml: string;
  private nextRequestId = 1;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.output = vscode.window.createOutputChannel("EditorLM PDF Navigation");
    context.subscriptions.push(this.output);
    this.viewerHtml = readFileSync(
      path.join(context.extensionPath, "resources", "pdf-viewer", "assets", "pdf.js", "web", "viewer.html"),
      "utf8",
    );
  }

  register(): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      editorLmPdfViewType,
      this,
      { supportsMultipleEditorsPerDocument: true },
    );
  }

  prepareOpenAtPage(uri: vscode.Uri, page: number): number {
    const key = this.documentKey(uri);
    const request = { id: this.nextRequestId++, page };
    const requests = this.pendingPages.get(key) ?? [];
    requests.push(request);
    this.pendingPages.set(key, requests);
    this.log(uri, page, "queued for new panel");
    setTimeout(() => {
      if (this.removePendingPage(key, request.id)) {
        this.log(uri, page, "expired before panel creation");
      }
    }, 30_000);
    return request.id;
  }

  clearPreparedPage(uri: vscode.Uri, requestId: number): void {
    const key = this.documentKey(uri);
    this.removePendingPage(key, requestId);
  }

  openCustomDocument(uri: vscode.Uri): PdfDocument {
    return new PdfDocument(uri);
  }

  resolveCustomEditor(document: PdfDocument, panel: vscode.WebviewPanel): void {
    const key = this.documentKey(document.uri);
    const requests = this.pendingPages.get(key);
    const viewParameters = new URLSearchParams(document.uri.query);
    const isCitationView = viewParameters.has("editorlmPdfView");
    const requestIndex = isCitationView
      ? (requests?.findIndex(request => request.id === Number(viewParameters.get("request"))) ?? -1)
      : 0;
    const queuedPage = requestIndex >= 0 ? requests?.splice(requestIndex, 1)[0]?.page : undefined;
    // Restored citation tabs retain their requested page even after host restart.
    const restoredPage = isCitationView ? Number(viewParameters.get("page")) : undefined;
    const initialPage = queuedPage ?? (Number.isSafeInteger(restoredPage) && restoredPage! > 0 ? restoredPage : undefined);
    if (requests?.length === 0) this.pendingPages.delete(key);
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
    panel.webview.html = this.getHtml(document.uri, panel.webview, initialPage);
    let printing = false;
    panel.webview.onDidReceiveMessage(async (message: unknown) => {
      if (!message || typeof message !== "object") return;
      if ("printPdf" in message && message.printPdf === true && vscode.env.uiKind === vscode.UIKind.Web) {
        if (printing) return;
        printing = true;
        let endpoint: Awaited<ReturnType<typeof createPdfPrintServer>> | undefined;
        try {
          const source = document.uri.with({ query: "", fragment: "" });
          endpoint = await createPdfPrintServer(await vscode.workspace.fs.readFile(source), path.basename(source.fsPath));
          const external = await vscode.env.asExternalUri(vscode.Uri.parse(endpoint.url));
          if (!await vscode.env.openExternal(external)) throw new Error("The browser could not open the PDF.");
          panel.onDidDispose(endpoint.dispose);
        } catch (error) {
          endpoint?.dispose();
          void vscode.window.showErrorMessage(`Could not open PDF for printing: ${error instanceof Error ? error.message : String(error)}`);
        } finally { printing = false; }
        return;
      }
      if ("pdfPageApplied" in message && Number.isInteger((message as { pdfPageApplied?: unknown }).pdfPageApplied)) {
        this.log(document.uri, Number((message as { pdfPageApplied: number }).pdfPageApplied), "applied by viewer");
        return;
      }
      if (!("open" in message)) return;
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

  private getHtml(documentUri: vscode.Uri, webview: vscode.Webview, initialPage?: number): string {
    const assets = (...segments: string[]) => webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "resources", "pdf-viewer", "assets", ...segments),
    );
    const sourceUri = documentUri.with({ query: "", fragment: "" });
    const configuration = vscode.workspace.getConfiguration("editorlm", sourceUri);
    const config: PdfViewerConfig = {
      url: webview.asWebviewUri(sourceUri).toString(),
      docBaseUrl: webview.asWebviewUri(sourceUri).toString(),
      defaultZoomValue: configuration.get("pdfDefaultZoomValue", "auto"),
      sidebarViewOnLoad: configuration.get("pdfSidebarViewOnLoad", 0),
      initialPage,
      browserPrint: vscode.env.uiKind === vscode.UIKind.Web,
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

  private documentKey(uri: vscode.Uri): string {
    const key = path.resolve(uri.fsPath);
    return process.platform === "win32" ? key.toLocaleLowerCase("en-US") : key;
  }

  private removePendingPage(key: string, requestId: number): boolean {
    const requests = this.pendingPages.get(key);
    if (!requests) return false;
    const index = requests.findIndex((request) => request.id === requestId);
    if (index < 0) return false;
    requests.splice(index, 1);
    if (requests.length === 0) this.pendingPages.delete(key);
    return true;
  }

  private log(uri: vscode.Uri, page: number, status: string): void {
    this.output.appendLine(`${new Date().toISOString()} ${path.basename(uri.fsPath)} page=${page}: ${status}`);
  }
}
