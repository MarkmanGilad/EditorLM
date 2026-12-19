import * as vscode from 'vscode';
import * as path from 'path';
import { isSupportedLink } from './linkPolicy';

export async function openDocumentLink(href: unknown, documentUri: vscode.Uri): Promise<void> {
  try {
    if (!isSupportedLink(href)) throw new Error('Unsupported or empty link.');
    const raw = href.trim();
    if (/^(?:editorlm|vscode(?:-insiders)?):/i.test(raw)) {
      const url = new URL(raw);
      if (url.pathname === '/open-slide') {
        await vscode.commands.executeCommand('editorlm.openSlideEvidenceLink', raw);
        return;
      }
      // Forward the original query so the shared resolver can verify the cited version.
      const page = Number(url.searchParams.get('page'));
      if (!Number.isSafeInteger(page) || page < 1) throw new Error('Invalid PDF page link.');

      await vscode.commands.executeCommand('editorlm.openPdfEvidenceLink', raw);
      return;
    }
    if (/^(https?|mailto|tel|ftps?):/i.test(raw)) {
      if (!await vscode.env.openExternal(vscode.Uri.parse(raw))) throw new Error('Could not open the external link.');
      return;
    }
    let target: vscode.Uri;
    if (/^file:/i.test(raw)) {
      target = vscode.Uri.parse(raw);
    } else {
      const hash = raw.indexOf('#');
      const file = decodeURIComponent(hash < 0 ? raw : raw.slice(0, hash));
      const fragment = hash < 0 ? '' : decodeURIComponent(raw.slice(hash + 1));
      target = (file ? (path.isAbsolute(file)
        ? vscode.Uri.file(file)
        : vscode.Uri.joinPath(documentUri, '..', file.replace(/\\/g, '/')))
        : documentUri).with({ fragment });
    }
    const fileUri = target.with({ fragment: '', query: '' });
    await vscode.workspace.fs.stat(fileUri);
    const extension = path.extname(fileUri.path).toLowerCase();
    if (extension === '.pptx' && /^slide=/i.test(target.fragment)) {
      await vscode.commands.executeCommand('editorlm.openSlideAt', fileUri, target.fragment);
      return;
    }
    const pdfPage = /^page=(\d+)$/i.exec(target.fragment);
    if (extension === '.pdf' && pdfPage) {
      const folder = vscode.workspace.getWorkspaceFolder(fileUri);
      const page = Number(pdfPage[1]);
      if (folder && page > 0 && vscode.extensions.getExtension('editorlm.editorlm')) {
        await vscode.commands.executeCommand('editorlm.openPdfAtPage', path.relative(folder.uri.fsPath, fileUri.fsPath).replace(/\\/g, '/'), page);
        return;
      }
    }
    if (extension === '.html' || extension === '.htm') {
      await vscode.commands.executeCommand('vscode.openWith', target, 'workbench.editor.browser');
    } else if ((extension === '.md' || extension === '.markdown') && target.fragment) {
      await vscode.commands.executeCommand('editorlm-rtf-markdown-editor.openAnchor', target);
    } else {
      await vscode.commands.executeCommand('vscode.open', target);
    }
  } catch (error) {
    await vscode.window.showErrorMessage(`Unable to open link: ${error instanceof Error ? error.message : String(error)}`);
  }
}
