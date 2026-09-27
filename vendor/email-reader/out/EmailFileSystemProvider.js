"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vscode = require("vscode");
const path = require("path");
const prettyBytes = require("pretty-bytes");
const cache_1 = require("./cache");
class EmailFileSystemProvider {
    constructor() {
        this.emitter = new vscode.EventEmitter();
        this.onDidChangeFile = this.emitter.event;
    }
    watch(_uri, _options) {
        return new vscode.Disposable(() => { });
    }
    stat(uri) {
        const emailUri = vscode.Uri.parse(uri.query);
        const email = cache_1.default[emailUri.toString()];
        const name = path.basename(emailUri.path);
        if (!email) {
            const error = `${name} was not found in cache! ${Object.keys(cache_1.default)}`;
            vscode.window.showErrorMessage(error);
            throw new Error(error);
        }
        const { ctime, mtime } = email;
        if (uri.path === '/') {
            return { type: vscode.FileType.Directory, ctime, mtime, size: 0 };
        }
        if (uri.path === `/${name}.html`) {
            return { type: vscode.FileType.File, ctime, mtime, size: this.preview(email, uri).length };
        }
        const attachment = email.attachments.find(attachment => '/' + attachment.name === uri.path);
        if (attachment !== undefined) {
            return { type: vscode.FileType.File, ctime, mtime, size: attachment.size };
        }
        return { type: vscode.FileType.Unknown, ctime, mtime, size: 0 };
    }
    readDirectory(uri) {
        if (uri.path !== '/') {
            // TODO: Report
            return [];
        }
        const emailUri = vscode.Uri.parse(uri.query);
        const email = cache_1.default[emailUri.toString()];
        const name = path.basename(emailUri.path);
        if (!email) {
            const error = `${name} was not found in cache! ${Object.keys(cache_1.default)}`;
            vscode.window.showErrorMessage(error);
            throw new Error(error);
        }
        return [
            [`${name}.html`, vscode.FileType.File],
            ...email.attachments
                .filter(attachment => attachment.name)
                .map(attachment => [attachment.name, vscode.FileType.File]),
        ];
    }
    createDirectory(_uri) {
        const error = 'createDirectory should not be called';
        vscode.window.showErrorMessage(error);
        throw new Error(error);
    }
    readFile(uri) {
        const emailUri = vscode.Uri.parse(uri.query);
        const email = cache_1.default[emailUri.toString()];
        const name = path.basename(emailUri.path);
        if (!email) {
            const error = `${name} was not found in cache! ${Object.keys(cache_1.default)}`;
            vscode.window.showErrorMessage(error);
            throw new Error(error);
        }
        if (uri.path === `/${name}.html`) {
            return this.preview(email, uri);
        }
        const attachment = email.attachments.find(attachment => '/' + attachment.name === uri.path);
        if (attachment) {
            return attachment.content;
        }
        return Buffer.from([]);
    }
    writeFile(_uri, _content, _options) {
        const error = 'writeFile should not be called';
        vscode.window.showErrorMessage(error);
        throw new Error(error);
    }
    delete(_uri, _options) {
        const error = 'writeFile should not be called';
        vscode.window.showErrorMessage(error);
        throw new Error(error);
    }
    rename(_oldUri, _newUri, _options) {
        const error = 'rename should not be called';
        vscode.window.showErrorMessage(error);
        throw new Error(error);
    }
    preview(email, uri) {
        let html = '';
        html += `From: <strong>${email.from}</strong>`;
        html += '<br />';
        html += `To: <strong>${email.to}</strong>`;
        html += '<br />';
        html += `Subject: <strong>${email.subject}</strong>`;
        html += '<hr />';
        if (email.attachments.length > 0) {
            html += `Attachments (${email.attachments.length}):`;
            html += '<br />';
            for (const attachment of email.attachments) {
                const href = `${uri.scheme}:/${attachment.name}?${uri.query}`;
                html += `<a href='${href}'>${attachment.name} (${prettyBytes(attachment.size)})</a>`;
                html += '<br />';
            }
            html += '<hr />';
        }
        html += email.html;
        return Buffer.from(html);
    }
}
exports.default = EmailFileSystemProvider;
