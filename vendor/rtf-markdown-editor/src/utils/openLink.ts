import * as vscode from 'vscode';
import * as path from 'path';
import { isSupportedLink } from './linkPolicy';

export async function openDocumentLink(href: unknown, documentUri: vscode.Uri): Promise<void> {
  try {
    if (!isSupportedLink(href)) throw new Error('Unsupported or empty link.');
    const raw = href.trim();
    if (/^vscode(?:-insiders)?:/i.test(raw)) {
      const url = new URL(raw);
      const source = url.searchParams.get('path');
      const page = Number(url.searchParams.get('page'));
      if (!source || !Number.isSafeInteger(page) || page < 1) throw new Error('Invalid PDF page link.');
      // Call the known handler directly, avoiding OS protocol prompts and double decoding.
      await vscode.commands.executeCommand('editorlm.openPdfAtPage', source, page);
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
      if (!await vscode.env.openExternal(target)) throw new Error('Could not open the HTML document.');
    } else if ((extension === '.md' || extension === '.markdown') && target.fragment) {
      // Built-in preview understands Markdown headings and explicit HTML anchor IDs.
      await vscode.commands.executeCommand('markdown.showPreview', target);
    } else {
      await vscode.commands.executeCommand('vscode.open', target);
    }
  } catch (error) {
    await vscode.window.showErrorMessage(`Unable to open link: ${error instanceof Error ? error.message : String(error)}`);
  }
}
