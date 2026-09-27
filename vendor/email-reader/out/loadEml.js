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
exports.default = loadEml;
const vscode = require("vscode");
const mailparser = require("mailparser");
function loadEml(uri) {
    return __awaiter(this, void 0, void 0, function* () {
        const buffer = Buffer.from(yield vscode.workspace.fs.readFile(uri));
        const mail = yield mailparser.simpleParser(buffer);
        const { ctime, mtime } = yield vscode.workspace.fs.stat(uri);
        const formatAddress = (value) => {
            if (!value)
                return undefined;
            if (Array.isArray(value))
                return value.map(formatAddress).filter(Boolean).join(', ');
            return value.text;
        };
        const email = {
            ctime,
            mtime,
            from: formatAddress(mail.from),
            to: formatAddress(mail.to),
            cc: formatAddress(mail.cc),
            bcc: formatAddress(mail.bcc),
            date: mail.date ? mail.date.toString() : undefined,
            subject: mail.subject,
            html: mail.html || (mail.textAsHtml ? `<div dir="auto">${mail.textAsHtml}</div>` : mail.text),
            text: mail.text,
            attachments: [],
        };
        for (const attachment of mail.attachments) {
            const contentId = attachment.contentId
                ? attachment.contentId.replace(/^<|>$/g, '')
                : undefined;
            email.attachments.push({
                name: attachment.filename,
                size: attachment.size,
                content: attachment.content,
                contentId,
                contentType: attachment.contentType,
                inline: attachment.contentDisposition === 'inline' || !!contentId,
                kind: attachment.contentType === 'message/rfc822' ? 'email' : attachmentKind(attachment.filename, attachment.contentType),
                summary: attachmentSummary(attachment.content, attachment.filename, attachment.contentType),
            });
        }
        return email;
    });
}
function attachmentKind(fileName, contentType) {
    const extension = (fileName || '').toLowerCase().split('.').pop();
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
