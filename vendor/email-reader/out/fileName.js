"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeFileName = sanitizeFileName;
exports.shortenedFileName = shortenedFileName;
const path = require("path");
function sanitizeFileName(fileName) {
    const clean = fileName
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/^\.+$/, 'attachment')
        .trim();
    return clean || 'attachment';
}
function shortenedFileName(fileName, maximumLength = 120) {
    const safeName = sanitizeFileName(fileName);
    if (safeName.length <= maximumLength)
        return safeName;
    const extension = path.extname(safeName);
    return `${safeName.slice(0, maximumLength - extension.length)}${extension}`;
}
