import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as chardet from 'chardet';
import * as iconv from 'iconv-lite';
import { MessageFromWebview, MessageToWebview, EditorConfig, MarkdownMetadata } from '../types';
import { markdownToHtml, detectRTLCharacters, extractMermaidBlocks } from '../utils/markdownProcessor';
import { htmlToMarkdown } from '../utils/htmlProcessor';
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { RTLService } from '../services/RTLService';
import { exportToHTML, ExportOptions } from '../utils/htmlExporter';
import { exportToDOCX } from '../utils/docxExporter';
import { exportToPDF } from '../utils/pdfExporter';
import { openDocumentLink } from '../utils/openLink';
import { localImageName, markdownImageName } from '../utils/imagePaths';
import { splitHebrewPreview } from '../utils/documentDirection';
import { execFile } from 'child_process';

async function openExport(uri: vscode.Uri): Promise<void> {
  // The Windows file-URL handler can interpret UTF-8 bytes as the system code page.
  if (process.platform === 'win32' && uri.scheme === 'file' && /[^\x00-\x7F]/.test(uri.fsPath)) {
    const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
    execFile(explorer, [uri.fsPath], { windowsHide: true }, error => {
      // Explorer may return 1 after handing the file to an existing window.
      if (error && error.code !== 1) void vscode.env.openExternal(uri);
    });
    return;
  }
  await vscode.env.openExternal(uri);
}

export class MarkdownWordEditorProvider implements vscode.CustomEditorProvider {
  private readonly context: vscode.ExtensionContext;
  private documentMap: Map<string, WebviewDocument> = new Map();
  private panelMap: Map<string, vscode.WebviewPanel> = new Map();
  private readyPanels = new Set<string>();
  private pendingAnchors = new Map<string, string>();
  private pendingExports: Map<string, { type: 'docx' | 'html' | 'pdf'; options?: ExportOptions }> = new Map();
  private _onDidChangeCustomDocument = new vscode.EventEmitter<vscode.CustomDocumentContentChangeEvent<WebviewDocument>>();
  
  readonly onDidChangeCustomDocument = this._onDidChangeCustomDocument.event;

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  async openAnchor(uri: vscode.Uri): Promise<void> {
    const file = uri.with({ fragment: '', query: '' });
    const key = file.toString();
    this.pendingAnchors.set(key, uri.fragment);
    await vscode.commands.executeCommand('vscode.openWith', file, 'editorlm-rtf-markdown-editor.editor', { preview: false });
    this.sendPendingAnchor(key);
  }

  private sendPendingAnchor(key: string): void {
    const anchor = this.pendingAnchors.get(key);
    const panel = this.panelMap.get(key);
    if (anchor && panel && this.readyPanels.has(key)) {
      this.pendingAnchors.delete(key);
      void panel.webview.postMessage({ type: 'navigateAnchor', anchor });
    }
  }

  async openCustomDocument(
    uri: vscode.Uri,
    openContext: vscode.CustomDocumentOpenContext,
    token: vscode.CancellationToken
  ): Promise<vscode.CustomDocument> {
    // Parse fragment identifier for line navigation (RFC 7763 Section 3)
    const fragment = this.parseFragmentIdentifier(uri.fragment);
    const document = new WebviewDocument(uri, this.context, fragment);
    this.documentMap.set(uri.toString(), document);
    return document;
  }

  /**
   * Parse RFC 7763 fragment identifiers (#line=N syntax)
   */
  private parseFragmentIdentifier(fragment: string): { startLine?: number; endLine?: number } | undefined {
    if (!fragment) return undefined;

    // RFC 7763 Section 3.1: #line=N or #line=N,M
    const lineMatch = fragment.match(/^line=(\d+)(?:,(\d+))?$/);
    if (lineMatch) {
      const startLine = parseInt(lineMatch[1], 10);
      const endLine = lineMatch[2] ? parseInt(lineMatch[2], 10) : undefined;
      return { startLine, endLine };
    }

    return undefined;
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    token: vscode.CancellationToken
  ): Promise<void> {
    const webviewDocument = document as WebviewDocument;
    
    // Allow access to media folder and workspace folder
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
    const localResourceRoots = [vscode.Uri.joinPath(this.context.extensionUri, 'media')];
    if (workspaceFolder) {
      localResourceRoots.push(workspaceFolder.uri);
    }
    
    webviewPanel.webview.options = {
      enableScripts: true,
      enableCommandUris: false,
      enableForms: false,
      localResourceRoots,
    };

    webviewPanel.webview.html = this.getWebviewContent(webviewPanel.webview);

    this.panelMap.set(document.uri.toString(), webviewPanel);
    webviewPanel.onDidDispose(() => { this.panelMap.delete(document.uri.toString()); this.readyPanels.delete(document.uri.toString()); });

    webviewDocument.onDidChange((e: WebviewDocumentChangeEvent) => {
      let { html, mermaidSources } = markdownToHtml(splitHebrewPreview(e.content).body);
      html = this.convertImagePathsToWebviewUris(html, document.uri, webviewPanel.webview);
      webviewPanel.webview.postMessage({
        type: 'externalUpdate',
        revision: webviewDocument.revision,
        html,
        mermaidSources,
      } as MessageToWebview);
    });

    webviewPanel.webview.onDidReceiveMessage((message: MessageFromWebview) => {
      void this.handleWebviewMessage(message, webviewDocument, webviewPanel).catch(error => {
        void vscode.window.showErrorMessage(`Unable to save or update the Markdown document: ${error}`);
      });
    });
  }

  async saveCustomDocument(document: vscode.CustomDocument, cancellation: vscode.CancellationToken): Promise<void> {
    const webviewDocument = document as WebviewDocument;
    webviewDocument.save();
  }

  async saveCustomDocumentAs(
    document: vscode.CustomDocument,
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken
  ): Promise<void> {
    const webviewDocument = document as WebviewDocument;
    fs.writeFileSync(destination.fsPath, webviewDocument.getContent(), 'utf8');
  }

  async revertCustomDocument(document: vscode.CustomDocument, cancellation: vscode.CancellationToken): Promise<void> {
    const webviewDocument = document as WebviewDocument;
    webviewDocument.reload();
  }

  async backupCustomDocument(
    document: vscode.CustomDocument,
    context: vscode.CustomDocumentBackupContext,
    cancellation: vscode.CancellationToken
  ): Promise<vscode.CustomDocumentBackup> {
    const webviewDocument = document as WebviewDocument;
    fs.copyFileSync(webviewDocument.uri.fsPath, context.destination.fsPath);
    
    return {
      id: context.destination.toString(),
      delete: async () => {
        try {
          fs.unlinkSync(context.destination.fsPath);
        } catch (e) {
          // Ignore errors
        }
      },
    };
  }

  private async handleWebviewMessage(
    message: MessageFromWebview,
    document: WebviewDocument,
    panel: vscode.WebviewPanel
  ) {
    switch (message.type) {
      case 'contentReady':
        this.readyPanels.add(document.uri.toString());
        this.sendPendingAnchor(document.uri.toString());
        break;
      case 'navigationFailed':
        void vscode.window.showErrorMessage(`The requested section was not found: ${message.content}`);
        break;
      case 'openLink':
        void openDocumentLink(message.href, document.uri);
        break;
      case 'ready':
        this.sendInitialContent(document, panel);
        {
          const pending = this.pendingExports.get(document.uri.toString());
          if (pending) {
            this.pendingExports.delete(document.uri.toString());
            // Delay lets Mermaid initialize in the webview before export is triggered
            setTimeout(() => {
              if (pending.type === 'docx') {
                this.handleExportDOCX(document, panel);
              } else if (pending.type === 'pdf') {
                this.handleExportPDF(document, panel);
              } else {
                this.handleExportHTML(document, pending.options ?? {}, panel);
              }
            }, 500);
          }
        }
        break;

      case 'contentEdited':
        document.requireRevision(message.revision);
        document.updateContent(message.html || '', message.mermaidSources || {});
        this._onDidChangeCustomDocument.fire({ document });
        break;

      case 'contentChanged':
      case 'requestSaveNow':
        document.requireRevision(message.revision);
        if (message.html !== undefined) {
          document.updateContent(message.html, message.mermaidSources || {});
          this._onDidChangeCustomDocument.fire({ document });
        }
        // Let VS Code invoke saveCustomDocument and clear its dirty indicator.
        // Direct disk writes bypass that lifecycle and leave a stale dirty tab.
        if (!await vscode.workspace.save(document.uri)) {
          throw new Error('VS Code did not complete the save. The document remains unsaved.');
        }
        break;

      case 'updateMermaid':
        if (message.mermaidId && message.mermaidSource) {
          document.updateMermaidBlock(message.mermaidId, message.mermaidSource);
          document.save();
        }
        break;

      case 'openMermaidInVisualEditor':
        this.handleOpenInVisualEditor(document, panel, message.mermaidId, message.mermaidSource);
        break;

      case 'saveImageFile':
        if (message.imageData && message.fileName) {
          const savedPath = this.saveImageToAttachments(document.uri, message.imageData, message.fileName);
          
          // Convert to absolute path for webview URI
          const docDir = path.dirname(document.uri.fsPath);
          const absolutePath = path.join(docDir, savedPath);
          const imageUri = vscode.Uri.file(absolutePath);
          const webviewUri = panel.webview.asWebviewUri(imageUri);
          
          // Get image dimensions from base64
          const dimensions = this.getImageDimensions(message.imageData);
          
          panel.webview.postMessage({
            type: 'imageSaved',
            imagePath: markdownImageName(savedPath),
            imageUrl: webviewUri.toString(),
            imageWidth: dimensions.width,
            imageHeight: dimensions.height,
          } as MessageToWebview);
        }
        break;

      case 'exportHTML':
        this.handleExportHTML(document, message.options, panel);
        break;

      case 'exportHTMLSelfContained':
        this.handleExportHTML(document, {
          selfContained: true,
          basePath: path.dirname(document.uri.fsPath),
        }, panel);
        break;

      case 'exportDOCX':
        this.handleExportDOCX(document, panel);
        break;

      case 'exportPDF':
        this.handleExportPDF(document, panel);
        break;
    }
  }

  private sendInitialContent(document: WebviewDocument, panel: vscode.WebviewPanel) {
    const content = document.getContent();
    const preview = splitHebrewPreview(content);
    let { html, mermaidSources } = markdownToHtml(preview.body);
    
    // Use RTLService to create config
    const config = RTLService.createConfig(preview.body, true);
    if (preview.prefix) config.rtl = true;
    
    // Add RFC 7763 metadata to config
    const metadata = document.getMetadata();
    config.charset = metadata.charset;
    config.variant = metadata.variant;

    // Convert image paths to webview URIs
    html = this.convertImagePathsToWebviewUris(html, document.uri, panel.webview);

    panel.webview.postMessage({
      type: 'setContent',
      revision: document.revision,
      html,
      mermaidSources,
      config,
      fragment: metadata.fragment, // Send fragment for line navigation
    } as MessageToWebview);
  }

  /**
   * Click handler for a Mermaid diagram. Prefers the Mermaid Visual Editor
   * extension; falls back to the built-in modal by bouncing an
   * `openMermaidInModal` message back to the webview.
   *
   * Passes the picked diagram's source (and index parsed from MERMAID_<n>) so
   * the visual editor skips the thumbnail picker and opens that diagram active.
   * Older builds of the extension ignore the extra arg and show the picker —
   * still functional, just one extra click.
   *
   * Persists pending edits first; the visual editor reads from disk via
   * `openTextDocument(uri)`.
   */
  private async handleOpenInVisualEditor(
    document: WebviewDocument,
    panel: vscode.WebviewPanel,
    mermaidId?: string,
    mermaidSource?: string
  ): Promise<void> {
    const VISUAL_EDITOR_ID = 'NGPowerToys.mermaid-visual-editor';
    const OPEN_FROM_FILE = 'mermaidVisualEditor.openFromFile';

    const fallbackToModal = () => {
      panel.webview.postMessage({
        type: 'openMermaidInModal',
        mermaidId,
      } as MessageToWebview);
    };

    const ext = vscode.extensions.getExtension(VISUAL_EDITOR_ID);
    if (!ext) {
      fallbackToModal();
      return;
    }

    document.save();

    const options: { source?: string; index?: number } = {};
    if (mermaidSource) options.source = mermaidSource;
    const indexMatch = mermaidId && mermaidId.match(/^MERMAID_(\d+)$/);
    if (indexMatch) options.index = parseInt(indexMatch[1], 10);

    try {
      if (!ext.isActive) await ext.activate();
      await vscode.commands.executeCommand(OPEN_FROM_FILE, document.uri, options);
    } catch (err) {
      vscode.window.showErrorMessage(
        'Failed to open Mermaid Visual Editor: ' +
          (err instanceof Error ? err.message : String(err))
      );
      fallbackToModal();
    }
  }

  private getImageDimensions(base64Data: string): { width: number | null, height: number | null } {
    // For SVG, try to parse width/height from the SVG content
    if (base64Data.startsWith('data:image/svg')) {
      try {
        const base64Match = base64Data.match(/^data:image\/[^;]+;base64,(.+)$/);
        if (base64Match) {
          const svgContent = Buffer.from(base64Match[1], 'base64').toString('utf8');
          const widthMatch = svgContent.match(/width=["']([\d.]+)["']/);
          const heightMatch = svgContent.match(/height=["']([\d.]+)["']/);
          
          if (widthMatch && heightMatch) {
            return {
              width: Math.round(parseFloat(widthMatch[1])),
              height: Math.round(parseFloat(heightMatch[1]))
            };
          }
        }
      } catch (error) {
        console.error('[Image Dimensions] Error parsing SVG:', error);
      }
    }
    
    // For raster images (PNG, JPG), we can't easily get dimensions without a library
    // Return null to let the browser determine natural size
    return { width: null, height: null };
  }

  private saveImageToAttachments(documentUri: vscode.Uri, base64Data: string, fileName: string): string {
    if (!fileName || /[\\/:\0]/.test(fileName) || /^\.{1,2}$/.test(fileName)) {
      throw new Error('Invalid image name. Choose a local image file.');
    }
    const data = /^data:image\/[^;]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(base64Data);
    if (!data) throw new Error('Unable to read this image. Try inserting the image file again.');
    const buffer = Buffer.from(data[1], 'base64');
    if (!buffer.length) throw new Error('The image is empty.');
    const docName = path.parse(documentUri.fsPath).name;
    if (!docName || /^\.+$/.test(docName)) throw new Error('Save the document with a file name first.');
    const directory = path.join(path.dirname(documentUri.fsPath), '.attachments', '.' + docName);
    fs.mkdirSync(directory, { recursive: true });
    const { name, ext } = path.parse(fileName);
    for (let counter = 0; ; counter++) {
      const leaf = counter ? name + '_' + counter + ext : fileName;
      try {
        fs.writeFileSync(path.join(directory, leaf), buffer, { flag: 'wx' });
        return '.attachments/.' + docName + '/' + leaf;
      } catch (error) {
        // Another paste may create the same name. All other errors must reach
        // the editor before it inserts an image that was never saved.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  private async handleExportHTML(
    document: WebviewDocument,
    options: ExportOptions = {},
    panel: vscode.WebviewPanel
  ) {
    panel.webview.postMessage({ type: 'exportStart', message: 'Converting to HTML\u2026' });
    try {
      const markdown = document.getContent();
      const docName = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));

      // Pre-render Mermaid diagrams to PNG via the already-open editor webview
      const { mermaidSources } = extractMermaidBlocks(markdown);
      const mermaidImages = Object.keys(mermaidSources).length > 0
        ? await this.renderMermaidViaWebview(panel, mermaidSources)
        : {};

      // Generate HTML
      const isRTL = RTLService.detectRTLCharacters(markdown);
      const html = await exportToHTML(markdown, {
        ...options,
        title: docName,
        mermaidImages,
        rtl: options.rtl !== undefined ? options.rtl : isRTL,
      });

      // Ask user where to save
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(path.dirname(document.uri.fsPath), `${docName}.html`)),
        filters: { 'HTML Files': ['html'] },
      });

      if (uri) {
        // Write the HTML file
        fs.writeFileSync(uri.fsPath, html, 'utf8');
        vscode.window.showInformationMessage(`HTML exported to ${path.basename(uri.fsPath)}`);
        await openExport(uri);
      }
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to export HTML: ${error}`);
    } finally {
      panel.webview.postMessage({ type: 'exportDone' });
    }
  }

  private async handleExportDOCX(
    document: WebviewDocument,
    panel: vscode.WebviewPanel
  ) {
    panel.webview.postMessage({ type: 'exportStart', message: 'Converting to Word\u2026' });
    try {
      const markdown = document.getContent();
      const docName = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));

      // Pre-render Mermaid diagrams to PNG via the already-open editor webview
      const { mermaidSources } = extractMermaidBlocks(markdown);
      const mermaidImages = Object.keys(mermaidSources).length > 0
        ? await this.renderMermaidViaWebview(panel, mermaidSources)
        : {};

      const docx = await exportToDOCX(markdown, {
        title: docName,
        basePath: path.dirname(document.uri.fsPath),
        mermaidImages,
        rtl: RTLService.detectRTLCharacters(markdown),
      });

      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(path.dirname(document.uri.fsPath), `${docName}.docx`)),
        filters: { 'Word Documents': ['docx'] },
      });

      if (uri) {
        fs.writeFileSync(uri.fsPath, docx);
        vscode.window.showInformationMessage(`Word document exported to ${path.basename(uri.fsPath)}`);
        await openExport(uri);
      }
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to export Word document: ${error}`);
    } finally {
      panel.webview.postMessage({ type: 'exportDone' });
    }
  }

  private async handleExportPDF(
    document: WebviewDocument,
    panel: vscode.WebviewPanel
  ) {
    panel.webview.postMessage({ type: 'exportStart', message: 'Converting to PDF\u2026' });
    try {
      const markdown = document.getContent();
      const docName = path.basename(document.uri.fsPath, path.extname(document.uri.fsPath));

      // Pre-render Mermaid diagrams to PNG via the already-open editor webview
      const { mermaidSources } = extractMermaidBlocks(markdown);
      const mermaidImages = Object.keys(mermaidSources).length > 0
        ? await this.renderMermaidViaWebview(panel, mermaidSources)
        : {};

      const pdfBuffer = await exportToPDF(markdown, {
        title: docName,
        basePath: path.dirname(document.uri.fsPath),
        mermaidImages,
        rtl: RTLService.detectRTLCharacters(markdown),
      });

      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(path.dirname(document.uri.fsPath), `${docName}.pdf`)),
        filters: { 'PDF Files': ['pdf'] },
      });

      if (uri) {
        fs.writeFileSync(uri.fsPath, pdfBuffer);
        vscode.window.showInformationMessage(`PDF exported to ${path.basename(uri.fsPath)}`);
        await openExport(uri);
      }
    } catch (error) {
      const msg = String(error);
      if (msg.includes('PDF export requires Google Chrome')) {
        vscode.window.showErrorMessage(msg, 'Get Chrome').then(action => {
          if (action === 'Get Chrome') {
            vscode.env.openExternal(vscode.Uri.parse('https://www.google.com/chrome'));
          }
        });
      } else {
        vscode.window.showErrorMessage(`Failed to export PDF: ${msg}`);
      }
    } finally {
      panel.webview.postMessage({ type: 'exportDone' });
    }
  }

  /**
   * Export the document at `uri` using the same pipeline as the editor toolbar buttons.
   * If the file is already open in the custom editor the live webview is used directly.
   * If not, the editor is opened in the background (preserveFocus) and the export is
   * triggered automatically once the webview signals it is ready.
   */
  public async exportFromUri(
    uri: vscode.Uri,
    type: 'docx' | 'html' | 'pdf',
    options?: ExportOptions
  ): Promise<void> {
    const key = uri.toString();
    const panel = this.panelMap.get(key);
    const document = this.documentMap.get(key);

    if (panel && document) {
      // Already open — delegate to the live webview immediately
      if (type === 'docx') {
        await this.handleExportDOCX(document, panel);
      } else if (type === 'pdf') {
        await this.handleExportPDF(document, panel);
      } else {
        await this.handleExportHTML(document, options ?? {}, panel);
      }
    } else {
      // Not open — queue the export; it fires when the 'ready' message arrives
      this.pendingExports.set(key, { type, options });
      await vscode.commands.executeCommand(
        'vscode.openWith', uri, 'editorlm-rtf-markdown-editor.editor',
        { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }
      );
    }
  }

  /**
   * Ask the already-open editor webview to render Mermaid sources to PNG data URLs.
   * Returns a map of diagram IDs to PNG data URLs. Returns {} on timeout.
   */
  private renderMermaidViaWebview(
    panel: vscode.WebviewPanel,
    mermaidSources: Record<string, string>,
    timeoutMs = 30000
  ): Promise<Record<string, string>> {
    return new Promise<Record<string, string>>((resolve) => {
      const timer = setTimeout(() => {
        disposable.dispose();
        resolve({});
      }, timeoutMs);

      const disposable = panel.webview.onDidReceiveMessage((msg) => {
        if (msg.type === 'mermaidExportReady') {
          clearTimeout(timer);
          disposable.dispose();
          resolve(msg.mermaidImages || {});
        }
      });

      panel.webview.postMessage({
        type: 'renderMermaidForExport',
        mermaidSources,
      });
    });
  }

  private convertImagePathsToWebviewUris(html: string, documentUri: vscode.Uri, webview: vscode.Webview): string {
    // Replace img src attributes with webview URIs
    return html.replace(/<img([^>]*?)src="([^"]+)"([^>]*?)>/g, (match, pre, src, post) => {
      const directory = path.dirname(documentUri.fsPath);
      const local = localImageName(src, directory);
      if (!local) return match;
      const imagePath = vscode.Uri.file(path.resolve(directory, local));

      // Convert to webview URI
      const webviewUri = webview.asWebviewUri(imagePath);
      return `<img${pre}src="${webviewUri}"${post}>`;
    });
  }

  private getWebviewContent(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.bundle.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'editor.css')
    );

    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="en" dir="auto">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:; connect-src 'self' ${webview.cspSource} data:; child-src 'self'; frame-src https:;" />
  <link rel="stylesheet" href="${styleUri}">
  <title>RTF Markdown Editor</title>
</head>
<body>
  <div class="editor-wrapper">
    <div id="toolbar" class="toolbar"></div>
    <div id="editor-container" class="editor-container"></div>
    <div id="mermaid-modal" class="modal" style="display: none;">
      <div class="modal-content">
        <div class="modal-header">
          <h2>Edit Mermaid Diagram</h2>
          <button class="modal-close" id="modal-close">&times;</button>
        </div>
        <div class="modal-body">
          <textarea id="mermaid-source" class="mermaid-textarea"></textarea>
        </div>
        <div class="modal-footer">
          <button id="mermaid-save" class="btn btn-primary">Save</button>
          <button id="mermaid-cancel" class="btn btn-secondary">Cancel</button>
        </div>
      </div>
    </div>
    <div id="link-modal" class="modal" style="display: none;">
      <div class="modal-content">
        <div class="modal-header">
          <h2>Insert Link</h2>
          <button class="modal-close" id="link-modal-close">&times;</button>
        </div>
        <div class="modal-body" style="padding: 20px; min-height: 120px;">
          <div style="margin-bottom: 16px;">
            <label for="link-text" style="display: block; margin-bottom: 6px; font-weight: 600; font-size: 14px;">Link Text:</label>
            <input type="text" id="link-text" placeholder="Link text (optional)" style="width: calc(100% - 16px); padding: 10px 8px; border: 1px solid #d0d0d0; border-radius: 4px; font-size: 14px; box-sizing: border-box;">
          </div>
          <div style="margin-bottom: 0;">
            <label for="link-url" style="display: block; margin-bottom: 6px; font-weight: 600; font-size: 14px;">URL:</label>
            <input type="text" id="link-url" placeholder="https://example.com" style="width: calc(100% - 16px); padding: 10px 8px; border: 1px solid #d0d0d0; border-radius: 4px; font-size: 14px; box-sizing: border-box;">
            <div id="link-url-error" style="display: none; margin-top: 10px; padding: 10px 12px; background-color: #fff4f4; color: #d13438; border: 1px solid #f0adac; border-radius: 4px; font-size: 12px; line-height: 1.4; word-wrap: break-word;"></div>
          </div>
        </div>
        <div class="modal-footer">
          <button id="link-save" class="btn btn-primary">Insert Link</button>
          <button id="link-cancel" class="btn btn-secondary">Cancel</button>
        </div>
      </div>
    </div>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function diskDigest(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }
function startsWithBom(bytes: Buffer): boolean {
  return bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ||
    (bytes.length >= 2 && [0xfeff, 0xfffe].includes(bytes.readUInt16LE()));
}

class WebviewDocument extends vscode.Disposable implements vscode.CustomDocument {
  private _uri: vscode.Uri;
  private _documentData: string;
  private _savedText: string;
  private _hasBom: boolean;
  private _changeEmitter: vscode.EventEmitter<WebviewDocumentChangeEvent>;
  private _context: vscode.ExtensionContext;
  private _mermaidSources: Record<string, string> = {};
  private _watcher: vscode.FileSystemWatcher | null = null;
  private _metadata: MarkdownMetadata; // RFC 7763 metadata
  // Track the last observed disk bytes separately from unsaved editor content.
  private _diskHash = "";
  revision = 0;

  onDidChange: vscode.Event<WebviewDocumentChangeEvent>;

  constructor(uri: vscode.Uri, context: vscode.ExtensionContext, fragment?: { startLine?: number; endLine?: number }) {
    super(() => {
      this._changeEmitter.dispose();
      if (this._watcher) {
        this._watcher.dispose();
      }
    });
    this._uri = uri;
    this._context = context;
    
    // Detect charset using RFC 7763 required parameter (Section 2)
    const buffer = fs.readFileSync(uri.fsPath);
    const detectedCharset = this.detectCharset(buffer);
    
    // Decode with detected charset
    this._documentData = iconv.decode(buffer, detectedCharset);
    this._savedText = this._documentData;
    this._diskHash = diskDigest(buffer);
    this._hasBom = startsWithBom(buffer);
    
    // Initialize RFC 7763 metadata
    this._metadata = {
      charset: detectedCharset,
      variant: this.detectVariant(this._documentData),
      fragment,
      previewType: 'rendered',
    };
    
    this._changeEmitter = new vscode.EventEmitter();
    this.onDidChange = this._changeEmitter.event;

    this.setupFileWatcher();
  }

  /**
   * Detect character encoding per RFC 7763 Section 2 (required charset parameter)
   */
  private detectCharset(buffer: Buffer): string {
    const config = vscode.workspace.getConfiguration('editorlm-rtf-markdown-editor');
    const autoDetect = config.get<boolean>('detectCharsetAutomatically', true);
    
    if (!autoDetect) {
      return config.get<string>('defaultCharset', 'UTF-8');
    }

    // A short English heading is also valid UTF-8. An ASCII-only guess
    // would corrupt Hebrew added in the next edit or external save.
    if (!buffer.includes(0) && isUtf8(buffer)) return 'UTF-8';

    // Use chardet for detection
    const detected = chardet.detect(buffer);
    
    // Map common encodings to RFC 7763 standard names
    if (detected) {
      const charset = detected.toString().toUpperCase();
      // Normalize to standard names
      if (charset.startsWith('UTF-8') || charset === 'UTF8') return 'UTF-8';
      if (charset.startsWith('UTF-16LE')) return 'UTF-16LE';
      if (charset.startsWith('UTF-16BE')) return 'UTF-16BE';
      if (charset.startsWith('ISO-8859-1') || charset === 'ISO88591') return 'ISO-8859-1';
      if (charset.startsWith('WINDOWS-1252') || charset === 'CP1252') return 'Windows-1252';
      return charset;
    }
    
    // Default to UTF-8 if detection fails
    return 'UTF-8';
  }

  /**
   * Detect markdown variant per RFC 7763 Section 2 (optional variant parameter)
   */
  private detectVariant(content: string): string {
    const config = vscode.workspace.getConfiguration('editorlm-rtf-markdown-editor');
    const defaultVariant = config.get<string>('defaultVariant', 'GFM');
    
    // Detect GFM features
    const hasGFMFeatures = 
      /\|[^\n]+\|/.test(content) ||      // Tables
      /^~~[^~]+~~$/m.test(content) ||   // Strikethrough
      /^- \[[x ]\]/m.test(content);     // Task lists
    
    if (hasGFMFeatures) {
      return 'GFM';
    }
    
    return defaultVariant;
  }

  getMetadata(): MarkdownMetadata {
    return this._metadata;
  }

  get uri(): vscode.Uri {
    return this._uri;
  }

  getContent(): string {
    return this._documentData;
  }

  requireRevision(revision: number | undefined) {
    if (revision !== this.revision) throw new Error('The file changed externally. Wait for the refreshed document before editing.');
  }

  reload(buffer = fs.readFileSync(this._uri.fsPath)) {
    const charset = this.detectCharset(buffer);
    const text = iconv.decode(buffer, charset);
    this._metadata.charset = charset;
    this._documentData = this._savedText = text;
    this._diskHash = diskDigest(buffer);
    this._hasBom = startsWithBom(buffer);
    this.revision++;
    this._changeEmitter.fire({ content: this._documentData, mermaidSources: this._mermaidSources });
  }

  updateContent(html: string, mermaidSources: Record<string, string>) {
    this._mermaidSources = mermaidSources;
    
    const {prefix, suffix} = splitHebrewPreview(this._documentData);
    this._documentData = prefix + htmlToMarkdown(html, mermaidSources, this._uri.fsPath) + suffix;
  }

  updateMermaidBlock(mermaidId: string, source: string) {
    this._mermaidSources[mermaidId] = source;
  }

  save() {
    try {
      const disk = fs.readFileSync(this._uri.fsPath);
      if (this._documentData === this._savedText) {
        if (diskDigest(disk) !== this._diskHash) this.reload(disk);
        return;
      }
      const buffer = iconv.encode(this._documentData, this._metadata.charset, { addBOM: this._hasBom });
      if (iconv.decode(buffer, this._metadata.charset) !== this._documentData) {
        throw new Error('This file encoding cannot preserve the edited text. Use Save As to save a UTF-8 copy.');
      }
      if (!disk.equals(buffer)) {
        if (diskDigest(disk) !== this._diskHash) {
          throw new Error('The file changed externally. Your edits remain unsaved. Use Revert to load the disk version or Save As to preserve your edits separately.');
        }
        fs.writeFileSync(this._uri.fsPath, buffer);
      }
      this._diskHash = diskDigest(buffer);
      this._savedText = this._documentData;
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to save file: ${error}`);
      throw error;
    }
  }

  private setupFileWatcher() {
    this._watcher = vscode.workspace.createFileSystemWatcher(this._uri.fsPath);

    this._watcher.onDidChange(() => {
      try {
        const buffer = fs.readFileSync(this._uri.fsPath);
        if (diskDigest(buffer) === this._diskHash) return;
        if (this._documentData !== this._savedText) {
          void vscode.window.showErrorMessage('The file changed externally while you have unsaved edits. Use Save As to preserve your edits, or Revert to load the disk version.');
          return;
        }
        this.reload(buffer);
      } catch (error) { void vscode.window.showErrorMessage(`Unable to reload changed file: ${error}`); }

    });
  }
}

interface WebviewDocumentChangeEvent {
  content: string;
  mermaidSources: Record<string, string>;
}

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
