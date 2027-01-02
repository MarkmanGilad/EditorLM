import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { createPdfPrintServer } from "./pdfBrowserPrint";
import { trackPdfView } from "../tagging/viewerPorts.js";
import { pdfFragmentPage } from "./pdfPageNavigation";
import { direction, getInterfaceLocale, onInterfaceLocaleChanged, type InterfaceLocale } from "../ui/interfaceLocale.js";
import { pdfPrintFailure } from "../ui/pdfLinkMessages.js";

export const editorLmPdfViewType = "editorlm.pdfView";

interface PdfViewerConfig {
  locale: InterfaceLocale;
  url: string;
  docBaseUrl: string;
  resourceRoot: string;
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
  private readonly watcher: vscode.Disposable;
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  private readonly deleteEmitter = new vscode.EventEmitter<vscode.Uri>();

  readonly onDidChange = this.changeEmitter.event;
  readonly onDidDelete = this.deleteEmitter.event;

  constructor(readonly uri: vscode.Uri, extensionPath: string) {
    if (uri.scheme === "file" && vscode.env.uiKind === vscode.UIKind.Desktop) {
      const { watchLocalFile } = require(path.join(extensionPath, "resources", "preview-refresh.cjs"));
      this.watcher = watchLocalFile(uri, () => this.changeEmitter.fire(uri), () => this.deleteEmitter.fire(uri));
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(path.dirname(uri.fsPath), path.basename(uri.fsPath)),
    );
    this.watcher = watcher;
    watcher.onDidChange((changed) => this.changeEmitter.fire(changed));
    watcher.onDidCreate((changed) => this.changeEmitter.fire(changed));
    watcher.onDidDelete((deleted) => this.deleteEmitter.fire(deleted));
  }

  dispose(): void {
    this.watcher.dispose();
    this.changeEmitter.dispose();
    this.deleteEmitter.dispose();
  }
}

export class EditorLmPdfViewerProvider implements vscode.CustomReadonlyEditorProvider<PdfDocument> {
  private readonly openPanels = new Map<vscode.WebviewPanel, { key: string; requestedPage?: number }>();
  private readonly openingPreviews = new Map<string, { page: number; opened: Promise<unknown> }>();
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

  async navigateOpenPanel(uri: vscode.Uri, page: number): Promise<boolean> {
    const key = this.documentKey(uri);
    const matches = [...this.openPanels].filter(([, view]) => view.key === key);
    const existing = matches.find(([panel]) => panel.active) ?? matches.find(([panel]) => panel.visible) ?? matches[0];
    if (!existing) return false;
    const [panel, view] = existing;
    view.requestedPage = page;
    panel.reveal(panel.viewColumn);
    // A hidden webview may be recreated on reveal. Its ready message replays the latest request.
    await panel.webview.postMessage({ action: "goToPage", page });
    return true;
  }

  async openPreviewPage(uri: vscode.Uri): Promise<void> {
    const page = pdfFragmentPage(uri.fragment);
    if (page === undefined || !/\.pdf$/i.test(uri.path) || !["file", "vscode-remote"].includes(uri.scheme)) {
      throw new Error("Expected a local PDF page link.");
    }
    const key = this.documentKey(uri);
    if (await this.navigateOpenPanel(uri, page)) return;
    const opening = this.openingPreviews.get(key);
    if (opening) {
      opening.page = page;
      await opening.opened;
      return;
    }
    // The workbench can drop a fragment or coalesce two clicks before the panel resolves.
    const next = { page, opened: Promise.resolve().then(() =>
      vscode.commands.executeCommand("vscode.openWith", uri, editorLmPdfViewType, { preview: false })) };
    this.openingPreviews.set(key, next);
    try {
      await next.opened;
    } finally {
      this.openingPreviews.delete(key);
    }
  }

  openCustomDocument(uri: vscode.Uri): PdfDocument {
    return new PdfDocument(uri, this.context.extensionPath);
  }

  resolveCustomEditor(document: PdfDocument, panel: vscode.WebviewPanel): void {
    const key = this.documentKey(document.uri);
    const requests = this.pendingPages.get(key);
    const viewParameters = new URLSearchParams(document.uri.query);
    const isCitationView = viewParameters.has("editorlmPdfView");
    const requestIndex = isCitationView
      ? (requests?.findIndex(request => request.id === Number(viewParameters.get("request"))) ?? -1)
      : -1;
    const queuedPage = requestIndex >= 0 ? requests?.splice(requestIndex, 1)[0]?.page : undefined;
    // Restored citation tabs retain their requested page even after host restart.
    const restoredPage = isCitationView ? Number(viewParameters.get("page")) : undefined;
    const initialPage = queuedPage ?? (Number.isSafeInteger(restoredPage) && restoredPage! > 0 ? restoredPage : undefined)
      ?? (!isCitationView ? this.openingPreviews.get(key)?.page : undefined) ?? pdfFragmentPage(document.uri.fragment);
    if (requests?.length === 0) this.pendingPages.delete(key);
    const view: { key: string; requestedPage?: number } = { key };
    this.openPanels.set(panel, view);
    panel.onDidDispose(() => this.openPanels.delete(panel));
    const change = document.onDidChange(() => panel.webview.postMessage({ action: "reload" }));
    const deletion = document.onDidDelete(() => panel.dispose());
    const initialLocale = getInterfaceLocale();
    const updateLocale = () => panel.webview.postMessage({ action: "setLocale", locale: getInterfaceLocale() });
    const language = onInterfaceLocaleChanged(() => { void updateLocale(); });
    panel.onDidDispose(() => { change.dispose(); deletion.dispose(); language.dispose(); });

    const documentDirectory = vscode.Uri.joinPath(document.uri.with({ query: "", fragment: "" }), "..");
    const resourceRoot = panel.webview.asWebviewUri(documentDirectory).toString().replace(/\/?$/, "/");
    const viewerRoot = vscode.Uri.joinPath(this.context.extensionUri, "resources", "pdf-viewer");
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [documentDirectory, viewerRoot],
    };
    trackPdfView(document.uri, panel);
    panel.webview.html = this.getHtml(document.uri, panel.webview, resourceRoot, initialPage, initialLocale);
    let printing = false;
    panel.webview.onDidReceiveMessage(async (message: unknown) => {
      if (!message || typeof message !== "object") return;
      if ("pdfViewerReady" in message && message.pdfViewerReady === true) {
        if (view.requestedPage !== undefined) await panel.webview.postMessage({ action: "goToPage", page: view.requestedPage });
        // Hidden webviews can restart with their original HTML and miss change events.
        if (initialLocale !== getInterfaceLocale()) await updateLocale();
        return;
      }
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
        } catch {
          endpoint?.dispose();
          void vscode.window.showErrorMessage(pdfPrintFailure());
        } finally { printing = false; }
        return;
      }
      if ("pdfPageApplied" in message && Number.isInteger((message as { pdfPageApplied?: unknown }).pdfPageApplied)) {
        this.log(document.uri, Number((message as { pdfPageApplied: number }).pdfPageApplied), "applied by viewer");
        return;
      }
      if ("evidenceLink" in message && typeof message.evidenceLink === "string") {
        await vscode.commands.executeCommand("editorlm.openPdfEvidenceLink", message.evidenceLink);
        return;
      }
      if (!("open" in message)) return;
      const requested = (message as { open?: unknown }).open;
      if (typeof requested !== "string") return;
      if (!requested.startsWith(resourceRoot)) return;
      let target: vscode.Uri;
      try {
        // The PDF.js local-link service can request another PDF in this
        // document's directory. Never interpret the URL as a native file path.
        const [relativePath, fragment = ""] = requested.slice(resourceRoot.length).split("#", 2);
        const segments = decodeURIComponent(relativePath).split("/");
        if (segments.some(segment => !segment || segment === "." || segment === ".." || /[:\\\0]/.test(segment))
            || !/\.pdf$/i.test(segments.at(-1)!)) return;
        target = vscode.Uri.joinPath(documentDirectory, ...segments).with({ fragment: decodeURIComponent(fragment) });
      } catch {
        // Ignore malformed URI components from the document.
        return;
      }
      if (pdfFragmentPage(target.fragment) !== undefined && ["file", "vscode-remote"].includes(target.scheme)) {
        // Preserve the requested page even when the workbench drops the fragment.
        await this.openPreviewPage(target);
      } else {
        await vscode.commands.executeCommand("vscode.openWith", target, editorLmPdfViewType, { preview: false });
      }
    });
  }

  private getHtml(documentUri: vscode.Uri, webview: vscode.Webview, resourceRoot: string, initialPage?: number,
      locale = getInterfaceLocale()): string {
    const assets = (...segments: string[]) => webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "resources", "pdf-viewer", "assets", ...segments),
    );
    const sourceUri = documentUri.with({ query: "", fragment: "" });
    const configuration = vscode.workspace.getConfiguration("editorlm", sourceUri);
    const config: PdfViewerConfig = {
      locale,
      url: webview.asWebviewUri(sourceUri).toString(),
      docBaseUrl: webview.asWebviewUri(sourceUri).toString(),
      resourceRoot,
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
      .replace('<html dir="ltr"', `<html lang="${locale}" dir="${direction(locale)}"`)
      .replace('<link rel="resource" type="application/l10n" href="locale/locale.json" />', "")
      .replace('<script src="../build/pdf.mjs" type="module"></script>', "")
      .replace('<script src="viewer.mjs" type="module"></script>', "")
      .replace('<link rel="stylesheet" href="viewer.css" />', "")
      .replace("<title>PDF.js viewer</title>", `
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${webview.cspSource} blob: data:; script-src ${webview.cspSource} 'wasm-unsafe-eval'; worker-src ${webview.cspSource} blob:; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} blob: data:; font-src ${webview.cspSource} data:; media-src blob:; base-uri 'none'; form-action 'none';">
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
