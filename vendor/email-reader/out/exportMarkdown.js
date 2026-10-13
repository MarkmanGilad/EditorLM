"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.exportMarkdown = exportMarkdown;
const path = require("path");
const { renderMarkdown, encodeMarkdownUrl } = require("./emailMarkdown");
const vscode = require("vscode");
const fileName_1 = require("./fileName");
function exportMarkdown(email, sourceUri) {
    return __awaiter(this, void 0, void 0, function* () {
        const sourceName = (0, fileName_1.sanitizeFileName)(path.basename(sourceUri.path, path.extname(sourceUri.path))) || 'email';
        const destination = yield vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            defaultUri: vscode.Uri.file(path.dirname(sourceUri.fsPath)),
            openLabel: 'Choose parent folder',
            title: `Create ${sourceName}-export in…`,
        });
        if (!destination || destination.length === 0)
            return;
        const includeInline = yield vscode.window.showQuickPick([
            { label: 'Export all attachments', description: 'Include inline images and link them from the Markdown body', includeInline: true },
            { label: 'Exclude inline images', description: 'Export only regular attachments', includeInline: false },
        ], { placeHolder: 'Choose which attachments to export' });
        if (!includeInline)
            return;
        try {
            const folder = yield vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Exporting email as Markdown…' }, () => __awaiter(this, void 0, void 0, function* () {
                const exportFolder = yield uniqueExportFolder(destination[0], sourceUri);
                const attachmentsFolder = vscode.Uri.joinPath(exportFolder, 'attachments');
                yield vscode.workspace.fs.createDirectory(attachmentsFolder);
                const attachmentLinks = new Map();
                for (let index = 0; index < email.attachments.length; index++) {
                    const attachment = email.attachments[index];
                    if (attachment.inline && !includeInline.includeInline)
                        continue;
                    const fileName = yield uniqueAttachmentName(attachmentsFolder, attachment.name || `attachment-${index + 1}`);
                    yield vscode.workspace.fs.writeFile(vscode.Uri.joinPath(attachmentsFolder, fileName), attachment.content);
                    attachmentLinks.set(attachment, `attachments/${encodeMarkdownUrl(fileName)}`);
                }
                const markdown = renderMarkdown(email, sourceUri, attachmentLinks);
                yield vscode.workspace.fs.writeFile(vscode.Uri.joinPath(exportFolder, 'email.md'), Buffer.from(markdown, 'utf8'));
                return exportFolder;
            }));
            const action = yield vscode.window.showInformationMessage(`Exported Markdown to ${folder.fsPath}`, 'Open folder');
            if (action === 'Open folder') {
                yield vscode.commands.executeCommand('revealInExplorer', folder);
            }
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            vscode.window.showErrorMessage(`Markdown export failed: ${message}`);
        }
    });
}
function uniqueExportFolder(parent, sourceUri) {
    return __awaiter(this, void 0, void 0, function* () {
        const base = (0, fileName_1.sanitizeFileName)(path.basename(sourceUri.path, path.extname(sourceUri.path))) || 'email';
        let suffix = 0;
        while (true) {
            const name = suffix === 0 ? `${base}-export` : `${base}-export-${suffix}`;
            const candidate = vscode.Uri.joinPath(parent, name);
            try {
                yield vscode.workspace.fs.stat(candidate);
                suffix++;
            }
            catch (_a) {
                yield vscode.workspace.fs.createDirectory(candidate);
                return candidate;
            }
        }
    });
}
function uniqueAttachmentName(folder, rawName) {
    return __awaiter(this, void 0, void 0, function* () {
        const safeName = (0, fileName_1.sanitizeFileName)(rawName);
        const ext = path.extname(safeName);
        const stem = ext ? safeName.slice(0, -ext.length) : safeName;
        let counter = 0;
        while (true) {
            const name = counter === 0 ? safeName : `${stem} (${counter})${ext}`;
            try {
                yield vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, name));
                counter++;
            }
            catch (_a) {
                return name;
            }
        }
    });
}
