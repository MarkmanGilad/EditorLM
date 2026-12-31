import * as vscode from 'vscode';
import { openDocumentLink } from '../openDocumentLink';
import { watchLocalFile } from '../../../../../../resources/preview-refresh.cjs';
import { trackWord } from '../wordReading.cjs';
import { trackPresentation } from '../slideNavigation.cjs';
import { getWebviewHtml } from '../webviewHtml';
import { shouldUseGoogleFonts } from '../config';
import {
  type SelectionContextHandle,
  SelectionContextRegistry,
  selectionDocumentIdentity,
} from '../selectionContextRegistry';

/** Live webview panel + everything needed to rebuild its HTML, tracked so the
 *  HTML can be regenerated when the effective Google Fonts flag changes
 *  (CSP differs → full reload needed). */
interface OpenView {
  panel: vscode.WebviewPanel;
  extensionUri: vscode.Uri;
  fileType: 'docx' | 'xlsx' | 'pptx';
  selection: SelectionContextHandle;
  selectionSession: number;
}

/** Registry of every open OOXML webview across all three editor providers, so a
 *  single config/trust change can refresh them all at once. */
const openViews = new Set<OpenView>();

/**
 * Rebuild the HTML of every open OOXML webview.
 *
 * Called when `ooxmlViewer.useGoogleFonts` changes or workspace trust is granted:
 * the CSP is baked into the document `<head>`, so toggling Google Fonts requires a
 * full HTML reload rather than a re-render message. Re-setting `webview.html`
 * re-runs the bootstrap, which re-requests the bytes and re-instantiates the viewer
 * with the new flag.
 */
export function refreshAllWebviews(): void {
  for (const view of openViews) {
    renderWebview(view);
  }
}

/** Open the in-preview find popup in the active OOXML custom editor. */
export async function showFindInActiveWebview(): Promise<void> {
  const active = [...openViews].find((view) => view.panel.active);
  if (!active) return;
  await active.panel.webview.postMessage({ type: 'show-find' });
}

/** Set the webview HTML for a panel using the current effective flag. */
function renderWebview(view: OpenView): void {
  view.selectionSession++;
  view.selection.update(null);
  view.selection.updateView(null);
  view.panel.webview.html = getWebviewHtml(
    view.panel.webview,
    view.extensionUri,
    view.fileType,
    shouldUseGoogleFonts(),
    view.selectionSession,
  );
}

/**
 * Shared implementation for the docx / xlsx / pptx readonly custom editors. The
 * three formats differ only by their `viewType` and `fileType` tag; everything
 * else (CSP-gated HTML, byte hand-off, Google-Fonts wiring) is common.
 */
export abstract class BaseEditorProvider
  implements vscode.CustomReadonlyEditorProvider
{
  protected abstract readonly fileType: 'docx' | 'xlsx' | 'pptx';

  constructor(
    protected readonly context: vscode.ExtensionContext,
    private readonly selectionContexts: SelectionContextRegistry,
  ) {}

  async openCustomDocument(uri: vscode.Uri): Promise<vscode.CustomDocument> {
    return { uri, dispose: () => undefined };
  }

  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        vscode.Uri.joinPath(document.uri, '..'),
      ],
    };

    const selection = this.selectionContexts.track(
      webviewPanel,
      selectionDocumentIdentity(this.fileType, document.uri),
    );
    const view: OpenView = {
      panel: webviewPanel,
      extensionUri: this.context.extensionUri,
      fileType: this.fileType,
      selection,
      selectionSession: 0,
    };
    trackPresentation(document.uri, view);
    trackWord(document.uri, view);
    // A save can replace the file atomically or write multiple batches.
    // Reuse the same closed-package check as the other desktop previews.
    const disk = watchLocalFile(document.uri, () => renderWebview(view), undefined, () =>
      vscode.window.showWarningMessage('The Office preview still shows the previous save. ' +
        'The new file is incomplete or busy. EditorLM will keep checking.'));
    openViews.add(view);
    webviewPanel.onDidDispose(() => {
      disk.dispose();
      openViews.delete(view);
      selection.dispose();
    });

    const docUrl = webviewPanel.webview.asWebviewUri(document.uri).toString();

    webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'open-document-link') {
        if (!openViews.has(view) || this.fileType !== 'docx' || msg.selectionSession !== view.selectionSession || msg.fileType !== this.fileType) return;
        await openDocumentLink(msg.url, document.uri);
        return;
      }
      if (msg.type === 'webview-ready') {
        if (!openViews.has(view)) return;
        if (msg.selectionSession !== view.selectionSession) return;
        // Hidden webviews can be recreated with the same HTML/session. Each new
        // runtime needs its input; it guards duplicate initialization locally.
        await webviewPanel.webview.postMessage({
          type: 'ooxml-init',
          fileType: this.fileType,
          url: docUrl,
          useGoogleFonts: shouldUseGoogleFonts(),
          selectionSession: view.selectionSession,
        });
      } else if (msg.type === 'selection-context') {
        if (
          msg.selectionSession !== view.selectionSession ||
          msg.fileType !== this.fileType
        ) return;
        selection.update(msg.context ?? null);
      } else if (msg.type === 'viewer-location') {
        if (
          msg.selectionSession !== view.selectionSession ||
          msg.fileType !== this.fileType
        ) return;
        selection.updateView(msg.location ?? null);
      }
    });
    // Listen before setting HTML, which can immediately announce readiness.
    renderWebview(view);
  }
}
