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
exports.default = loadMsg;
const vscode = require("vscode");
const msgreader_1 = require("@kenjiuno/msgreader");
const decompressrtf_1 = require("@kenjiuno/decompressrtf");
const rtf_stream_parser_1 = require("rtf-stream-parser");
const iconv = require("iconv-lite");
function loadMsg(uri) {
    return __awaiter(this, void 0, void 0, function* () {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k;
        const buffer = Buffer.from(yield vscode.workspace.fs.readFile(uri));
        const msgReader = new msgreader_1.default(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
        const fileData = msgReader.getFileData();
        if (fileData.error) {
            throw new Error(fileData.error);
        }
        const { ctime, mtime } = yield vscode.workspace.fs.stat(uri);
        const fromAddress = fileData.senderSmtpAddress || fileData.senderEmail;
        const from = fileData.senderName
            ? (fromAddress ? `${fileData.senderName} <${fromAddress}>` : fileData.senderName)
            : fromAddress;
        const recipientsByType = { to: [], cc: [], bcc: [] };
        for (const recipient of (_a = fileData.recipients) !== null && _a !== void 0 ? _a : []) {
            const addr = recipient.smtpAddress || recipient.email;
            const formatted = recipient.name
                ? (addr ? `${recipient.name} <${addr}>` : recipient.name)
                : addr;
            if (!formatted)
                continue;
            const type = ((_b = recipient.recipType) !== null && _b !== void 0 ? _b : 'to').toLowerCase();
            (recipientsByType[type] = (_c = recipientsByType[type]) !== null && _c !== void 0 ? _c : []).push(formatted);
        }
        const html = (_e = (_d = extractHtmlBody(fileData)) !== null && _d !== void 0 ? _d : extractRtfHtml(fileData)) !== null && _e !== void 0 ? _e : plaintextToHtml(fileData.body);
        const email = {
            ctime,
            mtime,
            from,
            to: recipientsByType.to.join(', ') || undefined,
            cc: recipientsByType.cc.join(', ') || undefined,
            bcc: recipientsByType.bcc.join(', ') || undefined,
            date: fileData.clientSubmitTime || fileData.messageDeliveryTime,
            subject: fileData.subject,
            html,
            text: fileData.body,
            attachments: [],
        };
        for (const attachment of (_f = fileData.attachments) !== null && _f !== void 0 ? _f : []) {
            let data;
            try {
                data = msgReader.getAttachment(attachment);
            }
            catch (_l) {
                continue;
            }
            if (!(data === null || data === void 0 ? void 0 : data.content))
                continue;
            const embedded = !!attachment.innerMsgContent;
            const fileName = (_k = (_j = (_h = (_g = data.fileName) !== null && _g !== void 0 ? _g : attachment.fileName) !== null && _h !== void 0 ? _h : attachment.fileNameShort) !== null && _j !== void 0 ? _j : attachment.name) !== null && _k !== void 0 ? _k : (embedded ? 'attached-email.msg' : 'attachment');
            const content = Buffer.from(data.content);
            const contentId = stripBrackets(attachment.pidContentId);
            const contentType = embedded ? 'application/vnd.ms-outlook' : (attachment.attachMimeTag || guessMime(fileName));
            const inline = !!contentId || !!attachment.attachmentHidden;
            email.attachments.push({
                name: embedded && !/\.msg$/i.test(fileName) ? `${fileName}.msg` : fileName,
                size: content.length,
                content,
                contentId,
                contentType,
                inline,
                kind: embedded ? 'email' : attachmentKind(fileName, contentType),
                summary: attachmentSummary(content, fileName, contentType),
            });
        }
        return email;
    });
}
function extractHtmlBody(fileData) {
    if (typeof fileData.bodyHtml === 'string' && fileData.bodyHtml.trim().length > 0) {
        return fileData.bodyHtml;
    }
    if (fileData.html && fileData.html.byteLength > 0) {
        return decodeHtmlBytes(fileData.html);
    }
    return undefined;
}
function decodeHtmlBytes(bytes) {
    const buffer = Buffer.from(bytes);
    const head = buffer.slice(0, Math.min(buffer.length, 2048)).toString('latin1');
    const charsetMatch = head.match(/charset\s*=\s*["']?([\w-]+)/i);
    const charset = charsetMatch ? charsetMatch[1].toLowerCase() : 'utf-8';
    if (iconv.encodingExists(charset)) {
        return iconv.decode(buffer, charset);
    }
    return buffer.toString('utf-8');
}
function extractRtfHtml(fileData) {
    if (!fileData.compressedRtf || !fileData.compressedRtf.byteLength) {
        return undefined;
    }
    try {
        const decompressed = Buffer.from((0, decompressrtf_1.decompressRTF)(Array.from(fileData.compressedRtf)));
        const result = (0, rtf_stream_parser_1.deEncapsulateSync)(decompressed, { mode: 'either', decode: (buf, enc) => iconv.decode(Buffer.from(buf), enc) });
        if (result.mode === 'html') {
            return typeof result.text === 'string' ? result.text : result.text.toString('utf-8');
        }
        if (result.mode === 'text') {
            const text = typeof result.text === 'string' ? result.text : result.text.toString('utf-8');
            return plaintextToHtml(text);
        }
    }
    catch (_a) {
        // ignore - either not encapsulated HTML or unsupported encoding
    }
    return undefined;
}
function plaintextToHtml(text) {
    if (!text)
        return undefined;
    const escaped = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    return `<pre dir="auto">${escaped}</pre>`;
}
function attachmentKind(fileName, contentType) {
    const extension = fileName.toLowerCase().split('.').pop();
    if (contentType === 'text/calendar' || extension === 'ics')
        return 'calendar';
    if (contentType === 'text/vcard' || contentType === 'text/x-vcard' || extension === 'vcf')
        return 'contact';
    if (extension === 'eml' || extension === 'msg')
        return 'email';
    return 'file';
}
function attachmentSummary(content, fileName, contentType) {
    const kind = attachmentKind(fileName, contentType);
    if (kind === 'calendar')
        return calendarSummary(content.toString('utf8'));
    if (kind === 'contact')
        return contactSummary(content.toString('utf8'));
    return undefined;
}
function unfoldedLines(value) {
    return value.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
}
function calendarSummary(value) {
    const fields = {};
    for (const line of unfoldedLines(value)) {
        const separator = line.indexOf(':');
        if (separator < 0)
            continue;
        const key = line.slice(0, separator).split(';')[0].toUpperCase();
        if (!fields[key])
            fields[key] = line.slice(separator + 1).replace(/\\n/g, ' ').replace(/\\,/g, ',');
    }
    const parts = [fields.SUMMARY, fields.DTSTART, fields.LOCATION].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
}
function contactSummary(value) {
    const fields = {};
    for (const line of unfoldedLines(value)) {
        const separator = line.indexOf(':');
        if (separator < 0)
            continue;
        const key = line.slice(0, separator).split(';')[0].toUpperCase();
        if (!fields[key])
            fields[key] = line.slice(separator + 1).replace(/\\n/g, ' ').replace(/\\,/g, ',');
    }
    const name = fields.FN || fields.N;
    const email = fields.EMAIL;
    return [name, email].filter(Boolean).join(' · ') || undefined;
}
function stripBrackets(value) {
    if (!value)
        return undefined;
    return value.replace(/^<|>$/g, '');
}
function guessMime(fileName) {
    const ext = fileName.toLowerCase().split('.').pop();
    switch (ext) {
        case 'png': return 'image/png';
        case 'jpg':
        case 'jpeg': return 'image/jpeg';
        case 'gif': return 'image/gif';
        case 'bmp': return 'image/bmp';
        case 'svg': return 'image/svg+xml';
        case 'webp': return 'image/webp';
        case 'pdf': return 'application/pdf';
        case 'txt': return 'text/plain';
        default: return 'application/octet-stream';
    }
}
