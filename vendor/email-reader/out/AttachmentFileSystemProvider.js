"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.attachmentUri = attachmentUri;
exports.sanitizeFileName = sanitizeFileName;
const vscode = require("vscode");
const cache_1 = require("./cache");
function attachmentUri(emailUri, index, fileName) {
    const safeName = sanitizeFileName(fileName);
    const query = `source=${encodeURIComponent(emailUri.toString())}&index=${index}`;
    return vscode.Uri.from({ scheme: 'email-attachment', path: `/${safeName}`, query });
}
function sanitizeFileName(fileName) {
    const clean = fileName
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/^\.+$/, 'attachment')
        .trim();
    return clean || 'attachment';
}
class AttachmentFileSystemProvider {
    constructor() {
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeFile = this.emitter.event;
    }
    watch(_uri, _options) {
        return new vscode.Disposable(() => { });
    }
    stat(uri) {
        const attachment = this.getAttachment(uri);
        return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: attachment.size };
    }
    readDirectory(_uri) {
        throw vscode.FileSystemError.FileNotFound();
    }
    readFile(uri) {
        return this.getAttachment(uri).content;
    }
    createDirectory(_uri) { throw vscode.FileSystemError.NoPermissions(); }
    writeFile(_uri, _content, _options) { throw vscode.FileSystemError.NoPermissions(); }
    delete(_uri, _options) { throw vscode.FileSystemError.NoPermissions(); }
    rename(_oldUri, _newUri, _options) { throw vscode.FileSystemError.NoPermissions(); }
    getAttachment(uri) {
        const reference = parseReference(uri);
        const email = cache_1.default[reference.emailUri.toString()];
        const attachment = email === null || email === void 0 ? void 0 : email.attachments[reference.index];
        if (!attachment)
            throw vscode.FileSystemError.FileNotFound(uri);
        return attachment;
    }
}
exports.default = AttachmentFileSystemProvider;
function parseReference(uri) {
    const params = new URLSearchParams(uri.query);
    const source = params.get('source');
    const index = Number(params.get('index'));
    if (!source || !Number.isInteger(index) || index < 0)
        throw vscode.FileSystemError.FileNotFound(uri);
    return { emailUri: vscode.Uri.parse(source), index };
}
